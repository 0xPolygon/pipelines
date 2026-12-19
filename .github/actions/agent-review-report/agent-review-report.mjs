// Posts the agent review on the pull request and decides the check.
//
// The check follows the first line of the review, with one exception: a review
// whose text matches a credential pattern is withheld and fails the check
// whatever its verdict. Nothing else of the prose can fail or pass the check, so
// a model that wanders cannot steer it. The log of a public repository is
// public and the review quotes that repository's text, so nothing of the
// review is printed here.
//
// The second line of the comment names the head commit that the workflow took
// from the event: the reviewing agent is given no commit and states none, so
// the comment never carries a commit the model could have made up.
//
// The model's text is not posted as it is. A comment on a public repository is
// public at once and a key in it cannot be taken back, so a review whose text
// matches a credential pattern is withheld whole: the comment carries one fixed
// sentence in its place and the check fails. The match is made on the text as it
// is and on a normalised copy of it, so a token that is escaped, written as HTML
// entities or wrapped over lines is found too; this stops accidental and escaped
// quoting, not a model that is steered to hide a key. An @ that does not follow
// a letter, a digit or an underscore is followed by a zero-width space so that
// the text cannot notify anyone; and the body is cut below the size that GitHub
// refuses, so a long review still gets its comment.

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

const WITHHELD =
  'The review was withheld: its text matched a credential pattern. Rerun the review; if it is withheld again, read the job log and review the change by hand.';
const TRUNCATED = '\n\n[The review was cut here: it was longer than a comment may be.]';
// GitHub refuses a comment body of more than 65536 characters. The cap is well
// below that, and it counts the whole body: the marker and header lines too.
const MAX_BODY_LENGTH = 60_000;
const ZERO_WIDTH_SPACE = '\u200B';

// Shapes of credential values: an Anthropic key, GitHub tokens, an AWS access
// key id and a private key block. A secret's name is not one: an ordinary
// review of a workflow quotes GITHUB_TOKEN=${{ secrets.GITHUB_TOKEN }}, and
// withholding it would fail the check for no leak. Each prefix needs a body of
// at least 20 characters, so that prose about a prefix is not a match.
const CREDENTIAL_PATTERNS = [
  /sk-ant-[A-Za-z0-9_-]{20,}/,
  /gh[pousr]_[A-Za-z0-9_-]{20,}/,
  /github_pat_[A-Za-z0-9_-]{20,}/,
  /AKIA[A-Za-z0-9]{16}/,
  // The space before KEY is optional so that the normalised copy, which joins
  // a header that is wrapped between PRIVATE and KEY, matches too.
  /-----BEGIN[A-Z ]*PRIVATE ?KEY/
];

const NAMED_ENTITIES = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['lowbar', '_'],
  ['nbsp', '\u00A0'],
  ['NewLine', '\n'],
  ['Tab', '\t']
]);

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

// A renderer shows an entity as its character, so one written as an entity
// still reads as the character; an entity that names nothing here stays as it is.
const decodeEntities = (text) =>
  text.replace(
    /&(?:#(\d{1,8})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z]+));/g,
    (entity, decimal, hex, name) => {
      if (name !== undefined) return NAMED_ENTITIES.get(name) ?? entity;
      const code = decimal === undefined ? Number.parseInt(hex, 16) : Number(decimal);
      return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    }
  );

// Each line break goes together with the white space around it, so that a token
// wrapped over lines is whole again. Spaces within a line stay: removing them
// would join the words of ordinary prose into a run that looks like a token.
// Split and trim, not a pattern with \s* on both sides of the break, which
// backtracks quadratically on a long run of spaces.
const joinLines = (text) => {
  const lines = text.split(/[\r\n]/);
  const last = lines.length - 1;
  return lines
    .map((line, index) => {
      const start = index === 0 ? line : line.trimStart();
      return index === last ? start : start.trimEnd();
    })
    .join('');
};

// The text as a reader sees it once a renderer has dropped escapes, decoded
// entities and joined wrapped lines: no backslash, no line break.
const normalise = (text) => joinLines(decodeEntities(text).replace(/\\/g, ''));

const looksLikeCredential = (text) => {
  const normalised = normalise(text);
  return CREDENTIAL_PATTERNS.some((pattern) => pattern.test(text) || pattern.test(normalised));
};

// An @ can name an account unless a letter, a digit or an underscore comes just
// before it, so every @ is changed but one in a word, as in owner/action@abc123
// or a@b.example. That includes one at the start of the text or inside markup,
// as in **@user** and *@user*.
const neutraliseMentions = (text) => text.replace(/(?<![A-Za-z0-9_])@/g, `@${ZERO_WIDTH_SPACE}`);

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
