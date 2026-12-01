// Reports whether this run should leave the release PR alone because a newer
// push has replaced it.
//
// Every push to the default branch starts a release run, and each run works
// from the commit that started it. When a second push lands while a run is
// still going, the older run would rebuild the release PR from its out-of-date
// checkout. If that second push was the release PR being merged, the older run
// finds no open release PR and opens a duplicate of the one just merged.
//
// A superseded run is only told to stand down when it has changesets pending,
// because that is the only case where it would write the release PR. With no
// changesets pending the run is the one that publishes its commit, and it must
// carry on even if a later push has landed, or that version would never be
// published. In pre mode the changeset files stay in place after versioning,
// so their presence says nothing about which path the run takes: the check is
// not applied and the run carries on as before.

import { appendFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Workflow commands are line-based and use % escapes; text echoed into
// `::error::` must not be able to start a new command.
const escapeCommandData = (text) =>
  String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

// The same file filter changesets uses to find changesets.
export function hasPendingChangesets(cwd) {
  const dir = resolve(cwd, '.changeset');
  if (!existsSync(dir)) return false;
  return readdirSync(dir).some(
    (file) => !file.startsWith('.') && file.endsWith('.md') && !/^README\.md$/i.test(file)
  );
}

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;
const GIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// A hung request would hold the version group, and every run queued behind
// it, until the job timeout. 5xx answers and network errors are retried; any
// other failure ends the read.
const readOnce = async ({ url, token, fetchImpl }) => {
  const response = await fetchImpl(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28'
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (response.status >= 500) {
    const err = new Error(`GitHub answered ${response.status}`);
    err.transient = true;
    throw err;
  }
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  // Only a real commit id counts: a malformed answer must fail the step, not
  // read as a head that differs from this run's commit.
  const sha = (await response.json())?.object?.sha;
  if (typeof sha !== 'string' || !GIT_SHA.test(sha))
    throw new Error('the response has no commit SHA');
  return sha;
};

// The git refs endpoint, not the commits one: it reads the ref itself, so it
// reflects a push as soon as the push is accepted. A read that still returned
// the previous head would make the newest run stand down; the next push
// recovers that.
export async function readBranchHead({
  apiUrl,
  repository,
  branch,
  token,
  fetchImpl = fetch,
  attempts = MAX_ATTEMPTS
}) {
  const path = branch.split('/').map(encodeURIComponent).join('/');
  const url = `${apiUrl}/repos/${repository}/git/ref/heads/${path}`;
  for (let attempt = 1; ; attempt++) {
    try {
      return await readOnce({ url, token, fetchImpl });
    } catch (err) {
      // A thrown non-HTTP error (network, timeout) has no `transient` flag but
      // is also retried; only answers that are final stop the loop.
      const final =
        err instanceof Error &&
        !err.transient &&
        (/^GitHub answered /.test(err.message) || /^the response has no/.test(err.message));
      if (final || attempt >= attempts) throw err;
    }
  }
}

export async function main({
  env = process.env,
  cwd = process.cwd(),
  fetchImpl = fetch,
  log = console.log,
  setOutput = (name, value) => appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`)
} = {}) {
  if (!hasPendingChangesets(cwd)) {
    log('No changesets pending: this run publishes its own commit, so it is never skipped.');
    setOutput('superseded', 'false');
    return 0;
  }
  if (existsSync(resolve(cwd, '.changeset/pre.json'))) {
    log('Pre mode: the superseded-run check is not applied.');
    setOutput('superseded', 'false');
    return 0;
  }

  const ref = env.REF ?? '';
  const sha = env.SHA ?? '';
  if (!ref.startsWith('refs/heads/') || sha === '') {
    log(
      `::error::Cannot tell which branch and commit this run is for ` +
        `(ref '${escapeCommandData(ref)}', sha '${escapeCommandData(sha)}').`
    );
    return 1;
  }
  const branch = ref.slice('refs/heads/'.length);

  let head;
  try {
    head = await readBranchHead({
      apiUrl: env.GITHUB_API_URL || 'https://api.github.com',
      repository: env.REPOSITORY ?? '',
      branch,
      token: env.GITHUB_TOKEN ?? '',
      fetchImpl
    });
  } catch (err) {
    // Fails rather than guessing: carrying on could open a duplicate release
    // PR, and the job is safe to re-run.
    log(
      `::error::Could not read the head of ${escapeCommandData(branch)}: ` +
        `${escapeCommandData(err instanceof Error ? err.message : err)}. Re-run the job.`
    );
    return 1;
  }

  if (head === sha) {
    log(`This run's commit ${sha} is the head of ${branch}.`);
    setOutput('superseded', 'false');
    return 0;
  }
  log(
    `::notice::Release PR left untouched: ${escapeCommandData(branch)} has moved from this ` +
      `run's commit ${sha} to ${head}. The run for the newer commit updates the release PR.`
  );
  setOutput('superseded', 'true');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main());
}
