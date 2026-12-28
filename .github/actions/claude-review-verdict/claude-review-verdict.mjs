// Decides the comment-mode Claude Code Review check, and posts its verdict.
//
// The review step can end successfully having posted nothing: the review
// command stops by itself on a pull request it judges already reviewed, and a
// green check would then claim a commit was read that never was. So the check
// does not follow the step's outcome. It passes only when this run left a
// review on the pull request: an inline comment on the head commit, or the
// command's summary comment (its body begins with SUMMARY_HEADING). Then this
// script posts one comment that names the head commit, so each head that passes
// has a verdict naming it. Otherwise the check fails and nothing is posted.
//
// The head commit comes from the event, never from the model. Comments count
// only when the reviewer account wrote them at or after STARTED_AT, the time a
// step recorded just before the review began; the workflow runs one review per
// pull request at a time, so a comment in that window is this run's.

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MARKER = '<!-- claude-code-review-verdict -->';
// The first line of the review command's summary comment.
export const SUMMARY_HEADING = '## Code review';
export const NOTHING_POSTED =
  'The review posted nothing on this head commit in this run, so this check fails. ' +
  'Its outcome summary above says why. Run the job again.';

const PAGE_SIZE = 100;
const REQUEST_TIMEOUT_MS = 15_000;

// The comments of this run on this head: inline comments on the head commit,
// and summary comments of the review command, by the reviewer, created at or
// after startedAt.
export const findReview = ({ issueComments, reviewComments, reviewer, headSha, startedAt }) => {
  const since = Date.parse(startedAt);
  if (Number.isNaN(since)) throw new Error(`STARTED_AT is not a time: ${startedAt}`);
  const ours = (c) => c?.user?.login === reviewer && Date.parse(c.created_at) >= since;
  return {
    inline: reviewComments.filter((c) => ours(c) && c.commit_id === headSha).length,
    summaries: issueComments.filter(
      (c) => ours(c) && typeof c.body === 'string' && c.body.trimStart().startsWith(SUMMARY_HEADING)
    ).length
  };
};

export const verdictBody = ({ headSha, inline, summaries, runUrl }) =>
  [
    MARKER,
    `Claude Code Review read head commit ${headSha}.`,
    '',
    inline > 0
      ? `It posted ${inline} inline comment${inline === 1 ? '' : 's'} on this commit.`
      : 'It posted its summary comment and no inline comments.',
    ...(runUrl ? ['', `Run: ${runUrl}`] : [])
  ].join('\n');

const request = async ({ api, token, method = 'GET', path, body }) => {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
      ...(body ? { 'content-type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}`);
  return response.json();
};

const listAll = async ({ api, token, path, since }) => {
  const all = [];
  for (let page = 1; ; page++) {
    const items = await request({
      api,
      token,
      path: `${path}?per_page=${PAGE_SIZE}&page=${page}&since=${encodeURIComponent(since)}`
    });
    all.push(...items);
    if (items.length < PAGE_SIZE) return all;
  }
};

export const main = async (env = process.env) => {
  const required = ['GITHUB_TOKEN', 'REPOSITORY', 'PULL_REQUEST_NUMBER', 'HEAD_SHA', 'STARTED_AT'];
  const missing = required.filter((name) => !env[name]);
  if (missing.length > 0) throw new Error(`Missing environment: ${missing.join(', ')}`);
  if (!/^[0-9a-f]{40}$/.test(env.HEAD_SHA)) throw new Error('HEAD_SHA is not a full commit SHA');
  const api = env.GITHUB_API_URL || 'https://api.github.com';
  const token = env.GITHUB_TOKEN;
  const reviewer = env.REVIEWER_LOGIN || 'claude[bot]';
  const base = `/repos/${env.REPOSITORY}`;
  const number = env.PULL_REQUEST_NUMBER;

  const [issueComments, reviewComments] = await Promise.all([
    listAll({ api, token, path: `${base}/issues/${number}/comments`, since: env.STARTED_AT }),
    listAll({ api, token, path: `${base}/pulls/${number}/comments`, since: env.STARTED_AT })
  ]);
  const found = findReview({
    issueComments,
    reviewComments,
    reviewer,
    headSha: env.HEAD_SHA,
    startedAt: env.STARTED_AT
  });
  if (found.inline === 0 && found.summaries === 0) {
    console.log(`::error::${NOTHING_POSTED}`);
    return 1;
  }
  await request({
    api,
    token,
    method: 'POST',
    path: `${base}/issues/${number}/comments`,
    body: { body: verdictBody({ headSha: env.HEAD_SHA, ...found, runUrl: env.RUN_URL }) }
  });
  console.log(
    `Head ${env.HEAD_SHA} was reviewed in this run: ${found.inline} inline, ${found.summaries} summary.`
  );
  return 0;
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.log(`::error::${error.message}`);
      process.exit(1);
    }
  );
}
