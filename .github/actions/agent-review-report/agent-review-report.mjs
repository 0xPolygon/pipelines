// Posts the agent review on the pull request and decides the check.
//
// The check follows the first line of the review and nothing else of it, so a
// model that wanders cannot fail or pass the check through its prose. The log
// of a public repository is public and the review quotes that repository's
// text, so nothing of the review is printed here.
//
// The second line of the comment names the head commit that the workflow took
// from the event: the reviewing agent is given no commit and states none, so
// the comment never carries a commit the model could have made up.
//
// The model's text is not posted as it is. A comment on a public repository is
// public at once and a key in it cannot be taken back, so text that matches a
// credential pattern is withheld and the check fails; an @ is followed by a
// zero-width space so that the text cannot notify anyone; and the body is cut
// below the size that GitHub refuses, so a long review still gets its comment.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MARKER = '<!-- agent-review -->';
const NO_VERDICT =
  'The agent review did not end with a verdict line, so this check fails. Run the job again.';
const PASS =
  "The agent review's verdict is pass. Its findings, if any, are in the comment on the pull request.";
const FAIL =
  "The agent review's verdict is fail. Its findings are in the comment on the pull request. The review recommends; a person decides the disposition of each finding.";

const WITHHELD = 'The review was withheld: its text matched a credential pattern.';
const TRUNCATED = '\n\n[The review was cut here: it was longer than a comment may be.]';
// GitHub refuses a comment body of more than 65536 characters. The cap is well
// below that, and it counts the whole body: the marker and header lines too.
const MAX_BODY_LENGTH = 60_000;
const ZERO_WIDTH_SPACE = '\u200B';

// Shapes of credentials: an Anthropic key, GitHub tokens, an AWS access key
// id, a private key block, and an assignment to one of the secrets' own names.
const CREDENTIAL_PATTERNS = [
  /sk-ant-/,
  /gh[pousr]_[A-Za-z0-9_]{16,}/,
  /github_pat_[A-Za-z0-9_]{16,}/,
  /AKIA[A-Za-z0-9]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY/,
  /(?:ANTHROPIC_API_KEY|GITHUB_TOKEN|CLAUDE_API_KEY)=/
];

const REQUEST_TIMEOUT_MS = 15_000;
const PAGE_SIZE = 100;
// The account that a job's own token comments as. That token cannot read
// /user, so this is the account when the token does not name one.
const ACTIONS_ACCOUNT = 'github-actions[bot]';

// The field "result" of the entry whose "type" is "result" of the action's
// execution file; null when the file or the entry is missing.
const readReview = (file) => {
  try {
    const entries = JSON.parse(readFileSync(file, 'utf8'));
    const entry = Array.isArray(entries)
      ? entries.findLast((e) => e?.type === 'result')
      : undefined;
    return typeof entry?.result === 'string' ? entry.result : null;
  } catch {
    return null;
  }
};

// The first line that is not blank, when it is exactly a verdict line.
const readVerdict = (review) => {
  const first = review.split('\n').find((line) => line.trim() !== '');
  if (first === 'Verdict: pass') return 'pass';
  if (first === 'Verdict: fail') return 'fail';
  return null;
};

const looksLikeCredential = (text) => CREDENTIAL_PATTERNS.some((pattern) => pattern.test(text));

const neutraliseMentions = (text) => text.replaceAll('@', `@${ZERO_WIDTH_SPACE}`);

const capBody = (body) => {
  if (body.length <= MAX_BODY_LENGTH) return body;
  let end = MAX_BODY_LENGTH - TRUNCATED.length;
  // Never end on the first half of a surrogate pair: it cannot be sent.
  const last = body.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return body.slice(0, end) + TRUNCATED;
};

const makeClient = ({ apiUrl, token, fetchImpl }) => {
  const send = (method, path, body) =>
    fetchImpl(`${apiUrl}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  // Only the status is reported: an answer's text can quote what was sent.
  const succeeded = async (response) => {
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    return response.json();
  };
  return { send, succeeded };
};

const readOwnAccount = async ({ send }) => {
  const response = await send('GET', '/user');
  if (response.ok) {
    const login = (await response.json())?.login;
    if (typeof login === 'string' && login !== '') return login;
  }
  return ACTIONS_ACCOUNT;
};

// Only a comment that this account wrote counts: anyone can write the marker,
// and a pull request's author must not be able to take over the review comment.
const findOwnComment = async ({ client, issuePath, account }) => {
  for (let page = 1; ; page++) {
    const items = await client.succeeded(
      await client.send('GET', `${issuePath}/comments?per_page=${PAGE_SIZE}&page=${page}`)
    );
    const own = items.find(
      (comment) =>
        comment?.user?.login === account &&
        typeof comment.body === 'string' &&
        comment.body.split('\n')[0].replace(/\r$/, '') === MARKER
    );
    if (own) return own;
    if (items.length < PAGE_SIZE) return null;
  }
};

export async function main({ env = process.env, fetchImpl = fetch, log = console.log } = {}) {
  const review = readReview(env.EXECUTION_FILE ?? '');
  const verdict = review === null ? null : readVerdict(review);
  if (verdict === null) {
    log(NO_VERDICT);
    return 1;
  }

  const client = makeClient({
    apiUrl: (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, ''),
    token: env.GITHUB_TOKEN ?? '',
    fetchImpl
  });
  const repository = (env.REPOSITORY ?? '').split('/').map(encodeURIComponent).join('/');
  const issuePath = `/repos/${repository}/issues/${encodeURIComponent(env.PULL_REQUEST_NUMBER ?? '')}`;
  const withheld = looksLikeCredential(review);
  const text = withheld ? WITHHELD : neutraliseMentions(review);
  const body = capBody(`${MARKER}\nReviewed at: ${env.HEAD_SHA}\n${text}`);

  const account = await readOwnAccount(client);
  const existing = await findOwnComment({ client, issuePath, account });
  if (existing) {
    await client.succeeded(
      await client.send('PATCH', `/repos/${repository}/issues/comments/${existing.id}`, { body })
    );
  } else {
    await client.succeeded(await client.send('POST', `${issuePath}/comments`, { body }));
  }

  if (withheld) {
    log(WITHHELD);
    return 1;
  }
  log(verdict === 'pass' ? PASS : FAIL);
  return verdict === 'pass' ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main());
}
