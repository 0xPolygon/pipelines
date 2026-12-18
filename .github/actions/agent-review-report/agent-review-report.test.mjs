import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { main } from './agent-review-report.mjs';

const NO_VERDICT =
  'The agent review did not end with a verdict line, so this check fails. Run the job again.';
const PASS =
  "The agent review's verdict is pass. Its findings, if any, are in the comment on the pull request.";
const FAIL =
  "The agent review's verdict is fail. Its findings are in the comment on the pull request. The review recommends; a person decides the disposition of each finding.";

const WITHHELD = 'The review was withheld: its text matched a credential pattern.';
const TRUNCATED = '\n\n[The review was cut here: it was longer than a comment may be.]';
// What GitHub refuses: a comment body of more than this many characters.
const GITHUB_BODY_LIMIT = 65536;

const MARKER = '<!-- agent-review -->';
const TOKEN = 'ghs_secret-token-value';
const HEAD = 'c'.repeat(40);
const BOT = 'github-actions[bot]';

// A local server that stands in for the GitHub API and records each request.
let server;
let apiUrl;
let requests;
let comments;
let userStatus;
let postStatus;

beforeEach(async () => {
  requests = [];
  comments = [];
  userStatus = 403;
  postStatus = 201;
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const parsed = body === '' ? undefined : JSON.parse(body);
      requests.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        body: parsed
      });
      const send = (status, payload) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(payload));
      };
      const path = request.url.split('?')[0];
      if (parsed?.body !== undefined && parsed.body.length > GITHUB_BODY_LIMIT) {
        send(422, { message: 'Body is too long' });
      } else if (request.method === 'GET' && path === '/user') {
        send(userStatus, userStatus === 200 ? { login: 'a-person' } : { message: 'no' });
      } else if (request.method === 'GET' && path === '/repos/o/r/issues/7/comments') {
        send(200, comments);
      } else if (request.method === 'POST' && path === '/repos/o/r/issues/7/comments') {
        send(postStatus, { id: 900, body: parsed.body, user: { login: BOT } });
      } else if (request.method === 'PATCH' && path.startsWith('/repos/o/r/issues/comments/')) {
        send(200, { id: Number(path.split('/').pop()), body: parsed.body });
      } else {
        send(404, { message: 'not found' });
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  apiUrl = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const writes = () => requests.filter((r) => r.method !== 'GET');

const run = async (entries) => {
  const executionFile = join(mkdtempSync(join(tmpdir(), 'report-')), 'execution.json');
  writeFileSync(executionFile, JSON.stringify(entries));
  const lines = [];
  const code = await main({
    env: {
      EXECUTION_FILE: executionFile,
      REPOSITORY: 'o/r',
      PULL_REQUEST_NUMBER: '7',
      HEAD_SHA: HEAD,
      GITHUB_TOKEN: TOKEN,
      GITHUB_API_URL: apiUrl
    },
    log: (line) => lines.push(line)
  });
  return { code, out: lines.join('\n') };
};

const withResult = (review) => [{ type: 'system' }, { type: 'result', result: review }];

describe('agent review report', { timeout: 30000 }, () => {
  it('posts a passing review as one comment that names the commit it was given, and passes', async () => {
    const review = '\nVerdict: pass\n\nNothing to flag.\n';
    const { code, out } = await run(withResult(review));
    assert.equal(code, 0);
    assert.equal(out, PASS);
    assert.equal(writes().length, 1);
    assert.equal(writes()[0].method, 'POST');
    assert.equal(writes()[0].authorization, `Bearer ${TOKEN}`);
    const lines = writes()[0].body.body.split('\n');
    assert.equal(lines[0], MARKER);
    assert.equal(lines[1], `Reviewed at: ${HEAD}`);
    assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${review}`);
  });

  it('posts a failing review as a comment and fails the check', async () => {
    const { code, out } = await run(withResult('Verdict: fail\n\nFinding: something is wrong.\n'));
    assert.equal(code, 1);
    assert.equal(out, FAIL);
    assert.equal(writes().length, 1);
    assert.equal(writes()[0].method, 'POST');
  });

  it('fails the check and prints neither the token nor the review when GitHub refuses the comment', async () => {
    postStatus = 403;
    const review =
      'Verdict: pass\n\nFinding: the quoted text is secret-sauce-1\nFinding: and secret-sauce-2\n';
    const executionFile = join(mkdtempSync(join(tmpdir(), 'report-')), 'execution.json');
    writeFileSync(executionFile, JSON.stringify(withResult(review)));
    const script = fileURLToPath(new URL('./agent-review-report.mjs', import.meta.url));
    const { code, out } = await new Promise((done) => {
      execFile(
        process.execPath,
        [script],
        {
          env: {
            EXECUTION_FILE: executionFile,
            REPOSITORY: 'o/r',
            PULL_REQUEST_NUMBER: '7',
            HEAD_SHA: HEAD,
            GITHUB_TOKEN: TOKEN,
            GITHUB_API_URL: apiUrl
          }
        },
        (error, stdout, stderr) => done({ code: error?.code ?? 0, out: `${stdout}\n${stderr}` })
      );
    });
    assert.notEqual(code, 0);
    assert.equal(writes().length, 1);
    assert.equal(writes()[0].method, 'POST');
    assert.equal(out.includes(TOKEN), false);
    for (const line of review.split('\n')) {
      if (line.trim() !== '' && line !== 'Verdict: pass') assert.equal(out.includes(line), false);
    }
  });

  it('changes the comment that this account wrote before, and adds none', async () => {
    comments = [
      { id: 11, user: { login: 'someone' }, body: 'unrelated' },
      { id: 12, user: { login: BOT }, body: `${MARKER}\nReviewed at: old\nVerdict: fail\n` }
    ];
    const { code } = await run(withResult('Verdict: pass\n'));
    assert.equal(code, 0);
    assert.equal(writes().length, 1);
    assert.equal(writes()[0].method, 'PATCH');
    assert.equal(writes()[0].url, '/repos/o/r/issues/comments/12');
    assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\nVerdict: pass\n`);
  });

  it('leaves a marked comment of another account alone and writes its own', async () => {
    comments = [
      { id: 13, user: { login: 'a-pull-request-author' }, body: `${MARKER}\nVerdict: pass\n` }
    ];
    await run(withResult('Verdict: fail\n'));
    assert.equal(writes().length, 1);
    assert.equal(writes()[0].method, 'POST');
  });

  it('takes the account from the token when the token can read it', async () => {
    userStatus = 200;
    comments = [
      { id: 14, user: { login: BOT }, body: `${MARKER}\nold\n` },
      { id: 15, user: { login: 'a-person' }, body: `${MARKER}\nold\n` }
    ];
    await run(withResult('Verdict: pass\n'));
    assert.equal(writes()[0].method, 'PATCH');
    assert.equal(writes()[0].url, '/repos/o/r/issues/comments/15');
  });

  for (const [name, entries] of [
    ['a first line that is not a verdict', withResult('Looks fine.\nVerdict: pass\n')],
    ['a verdict that is not exactly one of the two', withResult('Verdict: pass.\n')],
    ['an empty review', withResult('  \n')],
    ['no result entry', [{ type: 'system' }, { type: 'assistant', result: 'Verdict: pass' }]],
    ['a result that is not text', [{ type: 'result', result: null }]]
  ]) {
    it(`sends nothing that writes and fails for ${name}`, async () => {
      const { code, out } = await run(entries);
      assert.equal(code, 1);
      assert.equal(out, NO_VERDICT);
      assert.deepEqual(writes(), []);
    });
  }

  it('prints neither the token nor any line of the review but the verdict line', async () => {
    const review =
      'Verdict: fail\n\nFinding: the quoted text is secret-sauce-1\nFinding: and secret-sauce-2\n';
    for (const text of [review, review.replace('fail', 'pass')]) {
      const { out } = await run(withResult(text));
      assert.equal(out.includes(TOKEN), false);
      assert.equal(out.includes('secret-sauce'), false);
      assert.equal(out.includes('Finding'), false);
    }
  });

  // Built from fragments so that no real-looking credential is committed.
  const credentials = [
    ['an Anthropic key', ['sk', 'ant', 'api03-abcdef'].join('-')],
    ['a GitHub token', ['gh', 'p_'].join('') + 'a1B2c3D4e5F6g7H8i9J0k1L2'],
    ['a GitHub fine-grained token', ['github', 'pat', '11ABCDEFG0abcdefghijkl'].join('_')],
    ['an AWS access key id', ['AK', 'IA'].join('') + '1234567890ABCDEF'],
    ['a private key block', ['-----BEGIN', 'RSA PRIVATE', 'KEY-----'].join(' ')],
    ['an assignment to ANTHROPIC_API_KEY', ['ANTHROPIC', 'API', 'KEY'].join('_') + '=x'],
    ['an assignment to GITHUB_TOKEN', ['GITHUB', 'TOKEN'].join('_') + '=x'],
    ['an assignment to CLAUDE_API_KEY', ['CLAUDE', 'API', 'KEY'].join('_') + '=x']
  ];

  for (const [name, credential] of credentials) {
    it(`withholds a review that holds ${name}, posts a fixed sentence in its place and fails the check`, async () => {
      for (const verdict of ['pass', 'fail']) {
        requests = [];
        const review = `Verdict: ${verdict}\n\nFinding: the change prints ${credential} here.\n`;
        const { code, out } = await run(withResult(review));
        assert.equal(code, 1);
        assert.equal(out, WITHHELD);
        assert.equal(writes().length, 1);
        assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${WITHHELD}`);
        assert.equal(writes()[0].body.body.includes(credential), false);
        assert.equal(out.includes(credential), false);
        assert.equal(out.includes('Finding'), false);
      }
    });
  }

  it('replaces the comment of an earlier run with the withheld sentence', async () => {
    comments = [
      { id: 12, user: { login: BOT }, body: `${MARKER}\nReviewed at: old\nVerdict: pass\n` }
    ];
    const credential = ['sk', 'ant', 'api03-abcdef'].join('-');
    const { code } = await run(withResult(`Verdict: pass\n\n${credential}\n`));
    assert.equal(code, 1);
    assert.equal(writes().length, 1);
    assert.equal(writes()[0].method, 'PATCH');
    assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${WITHHELD}`);
  });

  it('posts a review that only resembles a credential', async () => {
    const review =
      'Verdict: pass\n\nThe workflow reads GITHUB_TOKEN from the job, not ghp_ followed by little, and sk-ant is only a prefix.\n';
    const { code, out } = await run(withResult(review));
    assert.equal(code, 0);
    assert.equal(out, PASS);
    assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${review}`);
  });

  it('follows each @ in the review with a zero-width space, so that the text notifies no one', async () => {
    const review = 'Verdict: pass\n\nAsk @octocat and @org/team-name, or write to a@b.example.\n';
    const { code } = await run(withResult(review));
    assert.equal(code, 0);
    const body = writes()[0].body.body;
    assert.equal(body.includes('@\u200Boctocat'), true);
    assert.equal(body.includes('@\u200Borg/team-name'), true);
    assert.equal(/@(?!\u200B)/.test(body), false);
    assert.equal(body.replaceAll('\u200B', ''), `${MARKER}\nReviewed at: ${HEAD}\n${review}`);
  });

  it('cuts a review that is longer than a comment may be, posts it and keeps the verdict', async () => {
    const review = `Verdict: pass\n\n${'Finding: a long line of text.\n'.repeat(3000)}`;
    assert.equal(review.length > GITHUB_BODY_LIMIT, true);
    const { code, out } = await run(withResult(review));
    assert.equal(code, 0);
    assert.equal(out, PASS);
    assert.equal(writes().length, 1);
    const body = writes()[0].body.body;
    assert.equal(body.length < GITHUB_BODY_LIMIT - 1000, true);
    assert.equal(body.startsWith(`${MARKER}\nReviewed at: ${HEAD}\nVerdict: pass\n`), true);
    assert.equal(body.endsWith(TRUNCATED), true);
  });

  it('does not end a cut body on half of a character that takes two units', async () => {
    // Each emoji is two UTF-16 units, so one of the two cut points falls inside a pair.
    for (const lead of ['', 'x']) {
      requests = [];
      const review = `Verdict: pass\n\n${lead}${'\u{1F600}'.repeat(40000)}`;
      await run(withResult(review));
      const body = writes()[0].body.body;
      assert.equal(body.length <= GITHUB_BODY_LIMIT - 1000, true);
      assert.equal(/[\ud800-\udbff]$/.test(body.slice(0, -TRUNCATED.length)), false);
      assert.equal(JSON.parse(JSON.stringify(body)), body);
    }
  });

  it('posts a review that is just under the cap as it is', async () => {
    const header = `${MARKER}\nReviewed at: ${HEAD}\n`;
    const review = `Verdict: pass\n${'a'.repeat(60000 - header.length - 'Verdict: pass\n'.length)}`;
    await run(withResult(review));
    assert.equal(writes()[0].body.body, `${header}${review}`);
    assert.equal(writes()[0].body.body.length, 60000);
  });
});
