import type { PinVerdict } from './types.ts';

import { CALLEE_REPOSITORY, FULL_SHA, RELEASE_PIN_FLOOR_SHA } from './canonical.ts';

export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal; redirect: 'error' }
) => Promise<{
  status: number;
  headers?: { get: (name: string) => string | null };
  json: () => Promise<unknown>;
}>;

const REQUEST_TIMEOUT_MS = 10_000;
const BRANCH = 'main';
/** Distinct SHAs resolved per run; above it every pin is rejected so a pull request cannot spend the job token's rate limit. */
export const MAX_DISTINCT_SHAS = 20;

type Fetched = { ok: true; body: unknown } | { ok: false; reason: string };
type CompareResult = { ok: true; status: string } | { ok: false; reason: string };
/** `merge` is true when a merged pull request into main has exactly this commit as its merge commit. */
type MergeResult = { ok: true; merge: boolean } | { ok: false; reason: string };

/**
 * One GET of a fixed api.github.com path under the shared repository. Anything
 * other than a 200 JSON body is an error, never a pass: callers turn it into an
 * unverifiable pin.
 */
const getJson = async ({
  path,
  fetchFn,
  token,
  timeoutMs
}: {
  path: string;
  fetchFn: FetchLike;
  token: string | undefined;
  timeoutMs: number;
}): Promise<Fetched> => {
  const url = `https://api.github.com/repos/${CALLEE_REPOSITORY}/${path}`;
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': 'release-conformance'
  };
  if (token !== undefined) headers['authorization'] = `Bearer ${token}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // A redirect could carry the Authorization header to another origin, so any redirect is an error.
    const response = await fetchFn(url, {
      headers,
      signal: controller.signal,
      redirect: 'error'
    });
    if (response.status >= 300 && response.status < 400) {
      return { ok: false, reason: `unexpected redirect (HTTP ${response.status})` };
    }
    if (response.status !== 200) {
      if (response.status === 403 || response.status === 429) {
        const limited =
          response.headers?.get('x-ratelimit-remaining') === '0' ||
          response.headers?.get('retry-after') != null ||
          /rate limit/i.test(await response.json().then(JSON.stringify, () => ''));
        if (limited) {
          return {
            ok: false,
            reason: `HTTP ${response.status}, GitHub API rate limit reached; a re-run clears it`
          };
        }
      }
      return { ok: false, reason: `HTTP ${response.status}` };
    }
    return { ok: true, body: await response.json() };
  } catch (err) {
    if (controller.signal.aborted) return { ok: false, reason: `timed out after ${timeoutMs} ms` };
    // fetch reports a refused redirect and a network failure alike (a TypeError), so say both.
    if (err instanceof TypeError) {
      const cause = err.cause instanceof Error ? err.cause.message : '';
      return {
        ok: false,
        reason: /redirect/i.test(`${err.message} ${cause}`)
          ? 'redirect refused'
          : 'redirect refused or network error'
      };
    }
    return { ok: false, reason: err instanceof Error ? err.name : 'request failed' };
  } finally {
    clearTimeout(timer);
  }
};

const compare = async ({
  base,
  head,
  ...rest
}: {
  base: string;
  head: string;
  fetchFn: FetchLike;
  token: string | undefined;
  timeoutMs: number;
}): Promise<CompareResult> => {
  const fetched = await getJson({ path: `compare/${base}...${head}?per_page=1`, ...rest });
  if (!fetched.ok) return fetched;
  const body = fetched.body;
  const status =
    typeof body === 'object' && body !== null && 'status' in body ? body.status : undefined;
  if (
    status === 'ahead' ||
    status === 'identical' ||
    status === 'behind' ||
    status === 'diverged'
  ) {
    return { ok: true, status };
  }
  return { ok: false, reason: 'unexpected response body' };
};

const PULLS_PAGE = 100;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * The pull requests that contain a commit. A pin must be the merge commit of
 * one merged into main: a commit inside a merged branch was never the tip of
 * main and may hold a state nobody reviewed on its own.
 */
const mergeCommitCheck = async ({
  sha,
  ...rest
}: {
  sha: string;
  fetchFn: FetchLike;
  token: string | undefined;
  timeoutMs: number;
}): Promise<MergeResult> => {
  const fetched = await getJson({ path: `commits/${sha}/pulls?per_page=${PULLS_PAGE}`, ...rest });
  if (!fetched.ok) return fetched;
  if (!Array.isArray(fetched.body)) return { ok: false, reason: 'unexpected response body' };
  const items: unknown[] = fetched.body;
  const matches = items.some((item) => {
    if (!isRecord(item)) return false;
    const { base, merge_commit_sha: mergeSha, merged_at: mergedAt } = item;
    // The lookup can list pull requests of forks; only one into the shared repository's own main counts.
    const baseRepo = isRecord(base) ? base['repo'] : undefined;
    const baseRepoName = isRecord(baseRepo) ? baseRepo['full_name'] : undefined;
    return (
      typeof mergedAt === 'string' &&
      mergedAt !== '' &&
      isRecord(base) &&
      base['ref'] === BRANCH &&
      typeof baseRepoName === 'string' &&
      baseRepoName.toLowerCase() === CALLEE_REPOSITORY.toLowerCase() &&
      typeof mergeSha === 'string' &&
      mergeSha.toLowerCase() === sha
    );
  });
  if (matches) return { ok: true, merge: true };
  // A full page with no match may hide the match on the next page; that is unknown, not a rejection.
  if (items.length >= PULLS_PAGE) {
    return { ok: false, reason: `more than ${PULLS_PAGE - 1} pull requests list this commit` };
  }
  return { ok: true, merge: false };
};

const reaches = (result: CompareResult): boolean | undefined =>
  result.ok ? result.status === 'ahead' || result.status === 'identical' : undefined;

/**
 * Resolves each distinct SHA once, with two compares and one pull-request lookup: is it reachable from
 * the shared repository's main, does it descend from the required floor, and is it the merge commit of a merged pull request.
 * SHAs are resolved one after another (each SHA's three calls run together) so a run never opens dozens of requests at once.
 * The optional `token` is sent only to the compare and commit-pulls endpoints
 * of 0xPolygon/pipelines on api.github.com, and only when given; the entry point passes the calling job's own token.
 */
export const resolvePins = async ({
  shas,
  fetchFn = fetch as FetchLike,
  token,
  timeoutMs = REQUEST_TIMEOUT_MS,
  floor = RELEASE_PIN_FLOOR_SHA,
  maxShas = MAX_DISTINCT_SHAS
}: {
  shas: Iterable<string>;
  fetchFn?: FetchLike;
  token?: string;
  timeoutMs?: number;
  floor?: string;
  maxShas?: number;
}): Promise<Map<string, PinVerdict>> => {
  const distinct = [...new Set(shas)];
  if (distinct.length > maxShas) {
    const reason = `more than ${maxShas} distinct commit SHAs are pinned, so none were checked; pin fewer or use \`@main\``;
    return new Map(
      distinct.map((sha): [string, PinVerdict] => [sha, { kind: 'unverifiable', reason }])
    );
  }
  const entries: [string, PinVerdict][] = [];
  for (const sha of distinct) {
    entries.push(
      await (async (): Promise<[string, PinVerdict]> => {
        // Checked here, before any URL is built, so no caller can steer the token to another path.
        if (!FULL_SHA.test(sha) || !FULL_SHA.test(floor)) {
          return [
            sha,
            { kind: 'unverifiable', reason: 'not a full 40-character lowercase commit SHA' }
          ];
        }
        const [onMain, aboveFloor, merged] = await Promise.all([
          compare({ base: sha, head: BRANCH, fetchFn, token, timeoutMs }),
          compare({ base: floor, head: sha, fetchFn, token, timeoutMs }),
          mergeCommitCheck({ sha, fetchFn, token, timeoutMs })
        ]);
        if (reaches(onMain) === false) return [sha, { kind: 'not-on-main' }];
        // An unverifiable main compare must not read as a definite floor verdict.
        if (onMain.ok && reaches(aboveFloor) === false) return [sha, { kind: 'older-than-floor' }];
        if (merged.ok && !merged.merge) return [sha, { kind: 'not-merge-commit' }];
        for (const result of [onMain, aboveFloor, merged]) {
          if (!result.ok) return [sha, { kind: 'unverifiable', reason: result.reason }];
        }
        return [sha, { kind: 'verified' }];
      })()
    );
  }
  return new Map(entries);
};
