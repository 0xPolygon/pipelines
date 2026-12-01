import type { PinVerdict } from './types.ts';

import { CALLEE_REPOSITORY, RELEASE_PIN_FLOOR_SHA } from './canonical.ts';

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

type CompareResult = { ok: true; status: string } | { ok: false; reason: string };

/**
 * One compare request. Anything other than a 200 with a recognised `status`
 * is an error, never a pass: the caller turns it into an unverifiable pin.
 */
const compare = async ({
  base,
  head,
  fetchFn,
  token,
  timeoutMs
}: {
  base: string;
  head: string;
  fetchFn: FetchLike;
  token: string | undefined;
  timeoutMs: number;
}): Promise<CompareResult> => {
  const url = `https://api.github.com/repos/${CALLEE_REPOSITORY}/compare/${base}...${head}`;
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
    const body = await response.json();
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
  } catch (err) {
    if (controller.signal.aborted) return { ok: false, reason: `timed out after ${timeoutMs} ms` };
    return { ok: false, reason: err instanceof Error ? err.name : 'request failed' };
  } finally {
    clearTimeout(timer);
  }
};

const reaches = (result: CompareResult): boolean | undefined =>
  result.ok ? result.status === 'ahead' || result.status === 'identical' : undefined;

/**
 * Resolves each distinct SHA once, with two compares: is it reachable from
 * the shared repository's main, and does it descend from the required floor.
 * The optional `token` is sent only to api.github.com's compare endpoint,
 * and only when given; the entry point passes the calling job's own token.
 */
export const resolvePins = async ({
  shas,
  fetchFn = fetch as FetchLike,
  token,
  timeoutMs = REQUEST_TIMEOUT_MS,
  floor = RELEASE_PIN_FLOOR_SHA
}: {
  shas: Iterable<string>;
  fetchFn?: FetchLike;
  token?: string;
  timeoutMs?: number;
  floor?: string;
}): Promise<Map<string, PinVerdict>> => {
  const distinct = [...new Set(shas)];
  const entries = await Promise.all(
    distinct.map(async (sha): Promise<[string, PinVerdict]> => {
      const [onMain, aboveFloor] = await Promise.all([
        compare({ base: sha, head: BRANCH, fetchFn, token, timeoutMs }),
        compare({ base: floor, head: sha, fetchFn, token, timeoutMs })
      ]);
      if (reaches(onMain) === false) return [sha, { kind: 'not-on-main' }];
      if (reaches(aboveFloor) === false) return [sha, { kind: 'older-than-floor' }];
      for (const result of [onMain, aboveFloor]) {
        if (!result.ok) return [sha, { kind: 'unverifiable', reason: result.reason }];
      }
      return [sha, { kind: 'verified' }];
    })
  );
  return new Map(entries);
};
