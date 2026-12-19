import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { main } from './agent-review-report.mjs';

const NO_VERDICT =
  'The agent review did not begin with a verdict line, so this check fails. Run the job again.';
const PASS =
  "The agent review's verdict is pass. Its findings, if any, are in the comment on the pull request.";
const FAIL =
  "The agent review's verdict is fail. Its findings are in the comment on the pull request. The review recommends; a person decides the disposition of each finding.";

const WITHHELD =
  'The review was withheld: its text matched a credential pattern. Rerun the review; if it is withheld again, read the job log, which names the pattern that matched, and review the change by hand.';
const TRUNCATED = '\n\n[The review was cut here: it was longer than a comment may be.]';
// What GitHub refuses: a comment body of more than this many characters.
const GITHUB_BODY_LIMIT = 65536;
// The cap of the script on the whole body, the marker and header lines too.
const BODY_CAP = 60000;

const MARKER = '<!-- agent-review -->';
const TOKEN = 'a-token-of-the-test';
const HEAD = 'c'.repeat(40);
// What the log says after the fixed sentence: the name of the pattern, nothing else.
const withheldLog = (name) => `${WITHHELD}\nmatched pattern: ${name}`;
const BOT = 'github-actions[bot]';

// A local server that stands in for the GitHub API and records each request.
let server;
let apiUrl;
let requests;
let comments;
let userStatus;
let postStatus;
let writeAnswer;

beforeEach(async () => {
  requests = [];
  comments = [];
  userStatus = 403;
  postStatus = 201;
  writeAnswer = undefined;
  server = createServer((request, response) => {
    let body = '';
    // Without this a character split across two chunks becomes two U+FFFD.
    request.setEncoding('utf8');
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
        if (writeAnswer !== undefined && request.method !== 'GET') {
          response.writeHead(status, { 'Content-Type': 'text/plain' });
          response.end(writeAnswer);
          return;
        }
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

  // Built from fragments at run time so that no real-looking credential is committed.
  const anthropicKey = ['sk', 'ant', 'api03'].join('-') + '-abcdefghijklmnopqrstuvwx';
  const githubToken = ['gh', 'p_'].join('') + 'a1B2c3D4e5F6g7H8i9J0k1L2';
  const credentials = [
    ['an Anthropic key', anthropicKey, 'anthropic-key'],
    ['a GitHub token', githubToken, 'github-token'],
    [
      'a GitHub fine-grained token',
      ['github', 'pat', '11ABCDEFG0abcdefghijkl'].join('_'),
      'github-pat'
    ],
    ['an AWS access key id', ['AK', 'IA'].join('') + '1234567890ABCDEF', 'aws-access-key-id'],
    ['a private key block', ['-----BEGIN', 'RSA PRIVATE', 'KEY-----'].join(' '), 'private-key']
  ];

  for (const [name, credential, patternName] of credentials) {
    it(`withholds a review that holds ${name}, posts a fixed sentence in its place and fails the check`, async () => {
      for (const verdict of ['pass', 'fail']) {
        requests = [];
        const review = `Verdict: ${verdict}\n\nFinding: the change prints ${credential} here.\n`;
        const { code, out } = await run(withResult(review));
        assert.equal(code, 1);
        assert.equal(out, withheldLog(patternName));
        assert.equal(writes().length, 1);
        assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${WITHHELD}`);
      }
    });
  }

  // The log of a public repository is public: it names the pattern and holds
  // nothing of the review. The comment holds the fixed sentence and no name.
  it('names the matched pattern in the log, and only the name, and not in the comment', async () => {
    const review = `Verdict: pass\n\nFinding: unique-prose-marker prints ${anthropicKey} here.\n`;
    const { out } = await run(withResult(review));
    assert.equal(out, withheldLog('anthropic-key'));
    assert.equal(out.includes('unique-prose-marker'), false);
    assert.equal(out.includes(anthropicKey), false);
    assert.equal(out.includes('Finding'), false);
    const body = writes()[0].body.body;
    assert.equal(body, `${MARKER}\nReviewed at: ${HEAD}\n${WITHHELD}`);
    for (const [, , patternName] of credentials) assert.equal(body.includes(patternName), false);
  });

  it('replaces the comment of an earlier run with the withheld sentence', async () => {
    comments = [
      { id: 12, user: { login: BOT }, body: `${MARKER}\nReviewed at: old\nVerdict: pass\n` }
    ];
    const { code } = await run(withResult(`Verdict: pass\n\n${anthropicKey}\n`));
    assert.equal(code, 1);
    assert.equal(writes().length, 1);
    assert.equal(writes()[0].method, 'PATCH');
    assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${WITHHELD}`);
  });

  // The text of a secret's name or of a prefix is not a credential: only a value is.
  describe('a review that quotes the shape of a credential and holds none', () => {
    const patternSource = (() => {
      const lines = readFileSync(
        fileURLToPath(new URL('./agent-review-report.mjs', import.meta.url)),
        'utf8'
      ).split('\n');
      const from = lines.findIndex((line) => line.startsWith('const CREDENTIAL_PATTERNS = ['));
      const to = lines.findIndex((line, index) => index > from && line === '];');
      return lines.slice(from, to + 1).join('\n');
    })();

    for (const [name, quoted] of [
      [
        'the name of a secret in a workflow',
        'The step sets `GITHUB_TOKEN=${{ secrets.GITHUB_TOKEN }}` and `ANTHROPIC_API_KEY=${{ secrets.ANTHROPIC_API_KEY }}`.'
      ],
      ['the pattern source of the script itself', `The script holds\n\n${patternSource}\n`],
      [
        'a prefix in a sentence, with no token after it',
        'A key that starts with sk-ant- is an Anthropic key. A GitHub token starts with ghp_, and an AWS key id with AKIA.'
      ]
    ]) {
      it(`is posted as it is and passes: ${name}`, async () => {
        assert.equal(patternSource.includes('CREDENTIAL_PATTERNS'), true);
        const review = `Verdict: pass\n\n${quoted}\n`;
        const { code, out } = await run(withResult(review));
        assert.equal(code, 0);
        assert.equal(out, PASS);
        assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${review}`);
      });
    }
  });

  // A token that a reader sees whole, but that the raw text does not hold whole.
  const hidden = [
    [
      'every hyphen and underscore escaped with a backslash',
      ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwx'].join('\\-'),
      'anthropic-key'
    ],
    [
      'a GitHub token with its underscores escaped',
      githubToken.replaceAll('_', '\\_'),
      'github-token'
    ],
    [
      'hyphens written as decimal and hexadecimal entities',
      ['sk', 'ant', 'api03'].join('&#45;') + '&#x2d;abcdefghijklmnopqrstuvwx',
      'anthropic-key'
    ],
    [
      'hyphens written as upper-case hexadecimal entities',
      anthropicKey.replaceAll('-', '&#X2D;'),
      'anthropic-key'
    ],
    [
      'underscores written as a named entity',
      githubToken.replaceAll('_', '&lowbar;'),
      'github-token'
    ],
    [
      'a token wrapped across a line break',
      `${anthropicKey.slice(0, 20)}\n${anthropicKey.slice(20)}`,
      'anthropic-key'
    ],
    [
      'a token wrapped with a space and a break',
      `${githubToken.slice(0, 8)} \n  ${githubToken.slice(8)}`,
      'github-token'
    ],
    [
      'a token wrapped with a carriage return and blank lines',
      `${anthropicKey.slice(0, 12)}\r\n\r\n   ${anthropicKey.slice(12)}`,
      'anthropic-key'
    ],
    [
      'a private key header wrapped between PRIVATE and KEY',
      ['-----BEGIN', 'RSA PRIVATE\nKEY-----'].join(' '),
      'private-key'
    ]
  ];

  for (const [name, text, patternName] of hidden) {
    it(`withholds a review that holds a token with ${name}`, async () => {
      const { code, out } = await run(
        withResult(`Verdict: pass\n\nThe change prints ${text} here.\n`)
      );
      assert.equal(code, 1);
      assert.equal(out, withheldLog(patternName));
      assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${WITHHELD}`);
    });
  }

  // Joining lines puts the last character of a line directly before the next
  // line, which would defeat the left boundary of a prefix. A token that starts a
  // line and is visible only once escapes or entities are resolved is still found
  // in the copy that keeps the line breaks.
  describe('a token that starts a line after a line that ends in a letter', () => {
    const body = 'a1B2c3D4e5F6g7H8i9J0k1L2';
    const ghp = ['gh', 'p_'].join('');
    const anthropicPrefix = ['sk', 'ant', ''].join('\\-');
    const startsLine = [
      [
        'an escaped underscore after a paragraph break',
        `The value is\n\n${['gh', 'p'].join('')}\\_${body}\n`,
        'github-token'
      ],
      [
        'an underscore written as an entity',
        `The token\n${['gh', 'p'].join('')}&lowbar;${body}\n`,
        'github-token'
      ],
      [
        'escaped hyphens on the line after the verdict',
        `Verdict: pass\n${anthropicPrefix}${body}\n`,
        'anthropic-key'
      ]
    ];

    for (const [name, text, patternName] of startsLine) {
      it(`withholds ${name}`, async () => {
        const review = text.startsWith('Verdict: pass') ? text : `Verdict: pass\n\n${text}`;
        const { code, out } = await run(withResult(review));
        assert.equal(code, 1);
        assert.equal(out, withheldLog(patternName));
        assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${WITHHELD}`);
      });
    }

    // The known limit, pinned: wrapped over lines and starting a line after a
    // letter, the token is whole only in the joined copy, where the letter before
    // it defeats the boundary. The README lists it.
    it('posts a token that is both wrapped and starts a line (known limit)', async () => {
      const review = `Verdict: pass\n\nThe token\n${ghp}${body.slice(0, 8)}\n${body.slice(8)}\n`;
      const { code, out } = await run(withResult(review));
      assert.equal(code, 0);
      assert.equal(out, PASS);
      assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${review}`);
    });
  });

  it('posts ordinary prose that holds a prefix, whose words add up to less than a token', async () => {
    const review =
      'Verdict: pass\n\nThe prefix sk-ant-\nis only a prefix here. Likewise ghp_ is one,\nand github_pat_ is another. Escape a hyphen as \\- or write &#45; or &amp; in a table.\n';
    const { code, out } = await run(withResult(review));
    assert.equal(code, 0);
    assert.equal(out, PASS);
    assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${review}`);
  });

  // A sentence about a prefix is not a token: the spaces of the sentence stay, so
  // its words are not joined into a run of 20 characters after the prefix.
  for (const [name, sentence] of [
    ['ghp_', 'ghp_ marks a GitHub token and is never posted'],
    ['sk-ant-', 'sk-ant- marks an Anthropic key and is never posted'],
    ['github_pat_', 'github_pat_ marks a fine-grained token and is never posted']
  ]) {
    it(`posts a sentence that says what ${name} marks`, async () => {
      const review = `Verdict: pass\n\n${sentence}.\n`;
      const { code, out } = await run(withResult(review));
      assert.equal(code, 0);
      assert.equal(out, PASS);
      assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${review}`);
    });
  }

  // The size of the body is what makes a prefix a credential: one character
  // fewer is posted and the exact size is withheld. Each string is built from
  // fragments at run time.
  const thresholds = [
    ['sk-ant-', ['sk', 'ant', ''].join('-'), 20, 'anthropic-key'],
    ['gh[pousr]_ (ghp_)', ['gh', 'p_'].join(''), 20, 'github-token'],
    ['gh[pousr]_ (ghu_)', ['gh', 'u_'].join(''), 20, 'github-token'],
    ['github_pat_', ['github', 'pat', ''].join('_'), 20, 'github-pat'],
    ['AKIA', ['AK', 'IA'].join(''), 16, 'aws-access-key-id']
  ];

  for (const [name, prefix, size, patternName] of thresholds) {
    it(`posts ${name} with a body of ${size - 1} characters and withholds one of ${size}`, async () => {
      const shorter = `Verdict: pass\n\nThe change prints ${prefix}${'a'.repeat(size - 1)} here.\n`;
      const first = await run(withResult(shorter));
      assert.equal(first.code, 0);
      assert.equal(first.out, PASS);
      assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${shorter}`);

      requests = [];
      const exact = `Verdict: pass\n\nThe change prints ${prefix}${'a'.repeat(size)} here.\n`;
      const second = await run(withResult(exact));
      assert.equal(second.code, 1);
      assert.equal(second.out, withheldLog(patternName));
    });
  }

  // A prefix counts at the start of a word only: an identifier that contains
  // one is not a credential, the same prefix after a space or a line break is.
  describe('a prefix inside an identifier', () => {
    const inside = 'weighs_in_the_balance_of_everything';
    const token = ['gh', 'p_'].join('') + 'a'.repeat(20);

    it('is posted as it is and passes', async () => {
      assert.equal(inside.includes(['gh', 's_'].join('')), true);
      const review = `Verdict: pass\n\nThe name ${inside} is long.\n`;
      const { code, out } = await run(withResult(review));
      assert.equal(code, 0);
      assert.equal(out, PASS);
      assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${review}`);
    });

    // Every prefix has its own boundary: a word of letters in front of a full
    // size body is posted, whichever prefix it is.
    for (const [name, prefix, size] of thresholds) {
      it(`is posted when ${name} follows letters in a word and has a full body`, async () => {
        const review = `Verdict: pass\n\nThe name word${prefix}${'a'.repeat(size)} is long.\n`;
        const { code, out } = await run(withResult(review));
        assert.equal(code, 0);
        assert.equal(out, PASS);
        assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${review}`);
      });
    }

    for (const [name, text] of [
      ['after a space', `The change prints ${token} here.`],
      ['at the start of a line', `The change prints\n${token}\nhere.`]
    ]) {
      it(`is withheld when the same prefix comes ${name}`, async () => {
        const { code, out } = await run(withResult(`Verdict: pass\n\n${text}\n`));
        assert.equal(code, 1);
        assert.equal(out, withheldLog('github-token'));
      });
    }
  });

  it('reads the verdict line of a review whose line breaks are \\r\\n', async () => {
    const { code, out } = await run(withResult('Verdict: pass\r\n\r\nNothing to flag.\r\n'));
    assert.equal(code, 0);
    assert.equal(out, PASS);
    assert.equal(writes().length, 1);
  });

  // A parser that is given text that is not JSON quotes a few characters of it
  // in its error, so the answer to a write is not parsed: only its status counts.
  for (const method of ['POST', 'PATCH']) {
    it(`does not parse the answer to a ${method} as JSON`, async () => {
      writeAnswer = 'plain-answer-marker';
      if (method === 'PATCH') {
        comments = [{ id: 12, user: { login: BOT }, body: `${MARKER}\nold\n` }];
      }
      const { code, out } = await run(withResult('Verdict: pass\n'));
      assert.equal(code, 0);
      assert.equal(out, PASS);
      assert.equal(writes()[0].method, method);
    });
  }

  it('follows an @ that starts a word with a zero-width space, so that the text notifies no one', async () => {
    const review =
      'Verdict: pass\n\n@someone, ask @octocat and (@org/team-name) or "@quoted"\n@line-start\n';
    const { code } = await run(withResult(review));
    assert.equal(code, 0);
    assert.equal(
      writes()[0].body.body,
      `${MARKER}\nReviewed at: ${HEAD}\n` +
        'Verdict: pass\n\n@\u200Bsomeone, ask @\u200Boctocat and (@\u200Borg/team-name) or "@\u200Bquoted"\n@\u200Bline-start\n'
    );
  });

  it('follows an @ inside markup with a zero-width space', async () => {
    await run(withResult('Verdict: pass\n\nAsk **@user** or *@user* or ~@user~ about it.\n'));
    assert.equal(
      writes()[0].body.body,
      `${MARKER}\nReviewed at: ${HEAD}\n` +
        'Verdict: pass\n\nAsk **@\u200Buser** or *@\u200Buser* or ~@\u200Buser~ about it.\n'
    );
  });

  it('follows an @ after an underscore with a zero-width space', async () => {
    await run(
      withResult(
        'Verdict: pass\n\nAsk _@user_ or __@user__ about it, and pin owner/action@abc123.\n'
      )
    );
    assert.equal(
      writes()[0].body.body,
      `${MARKER}\nReviewed at: ${HEAD}\n` +
        'Verdict: pass\n\nAsk _@\u200Buser_ or __@\u200Buser__ about it, and pin owner/action@abc123.\n'
    );
  });

  it('leaves an @ inside a word as it is', async () => {
    const review =
      'Verdict: pass\n\nPin owner/action@abc123 and write to a@b.example, or use npm i pkg@1.2.3.\n';
    await run(withResult(review));
    assert.equal(writes()[0].body.body, `${MARKER}\nReviewed at: ${HEAD}\n${review}`);
  });

  it('neutralises an @ that starts a word in a code span, as in `@types/x`', async () => {
    await run(withResult('Verdict: pass\n\nInstall `@types/x` and `pkg@1`.\n'));
    assert.equal(
      writes()[0].body.body,
      `${MARKER}\nReviewed at: ${HEAD}\nVerdict: pass\n\nInstall \`@\u200Btypes/x\` and \`pkg@1\`.\n`
    );
  });

  it('cuts a review that is longer than a comment may be, posts it and keeps the verdict', async () => {
    const review = `Verdict: pass\n\n${'Finding: a long line of text.\n'.repeat(3000)}`;
    assert.equal(review.length > GITHUB_BODY_LIMIT, true);
    const { code, out } = await run(withResult(review));
    assert.equal(code, 0);
    assert.equal(out, PASS);
    assert.equal(writes().length, 1);
    const body = writes()[0].body.body;
    assert.equal(body.length <= BODY_CAP, true);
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
      assert.equal(body.length <= BODY_CAP, true);
      assert.equal(/[\ud800-\udbff]$/.test(body.slice(0, -TRUNCATED.length)), false);
    }
  });

  const header = `${MARKER}\nReviewed at: ${HEAD}\n`;
  const reviewOfBodyLength = (length) =>
    `Verdict: pass\n${'a'.repeat(length - header.length - 'Verdict: pass\n'.length)}`;

  it('posts a body of exactly the cap as it is', async () => {
    const review = reviewOfBodyLength(BODY_CAP);
    await run(withResult(review));
    assert.equal(writes()[0].body.body, `${header}${review}`);
    assert.equal(writes()[0].body.body.length, BODY_CAP);
  });

  it('cuts a body of one character more than the cap, to the cap', async () => {
    const review = reviewOfBodyLength(BODY_CAP + 1);
    await run(withResult(review));
    const body = writes()[0].body.body;
    assert.equal(body.length, BODY_CAP);
    assert.equal(body.endsWith(TRUNCATED), true);
    assert.equal(body.startsWith(`${header}Verdict: pass\n`), true);
  });
});
