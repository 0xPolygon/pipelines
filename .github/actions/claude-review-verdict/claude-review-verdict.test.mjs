import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { findReview, main, MARKER, verdictBody } from './claude-review-verdict.mjs';

const HEAD = 'c'.repeat(40);
const OLD = 'a'.repeat(40);
const START = '2026-01-01T12:00:00Z';
const BEFORE = '2026-01-01T11:59:59Z';
const AFTER = '2026-01-01T12:03:00Z';
const BOT = 'claude[bot]';

const issue = (login, created_at, body) => ({ user: { login }, created_at, body });
const inline = (login, created_at, commit_id) => ({
  user: { login },
  created_at,
  commit_id,
  body: 'x'
});

describe('findReview', () => {
  const count = (issueComments, reviewComments) =>
    findReview({ issueComments, reviewComments, reviewer: BOT, headSha: HEAD, startedAt: START });

  it('ignores a summary the reviewer posted before this run started', () => {
    // The case that let a re-review pass: the earlier head's summary is on the PR.
    assert.deepEqual(count([issue(BOT, BEFORE, '## Code review\n\nNo issues found.')], []), {
      inline: 0,
      summaries: 0
    });
  });

  it('counts a summary the reviewer posted in this run', () => {
    assert.deepEqual(count([issue(BOT, AFTER, '## Code review\n\nNo issues found.')], []), {
      inline: 0,
      summaries: 1
    });
  });

  it('does not count a comment of this run that is not the summary', () => {
    const stopped = issue(BOT, AFTER, 'I stopped without reviewing.');
    assert.deepEqual(count([stopped], []), { inline: 0, summaries: 0 });
  });

  it('does not count another account', () => {
    assert.deepEqual(count([issue('someone', AFTER, '## Code review')], []), {
      inline: 0,
      summaries: 0
    });
  });

  it('counts inline comments only on the head commit', () => {
    assert.deepEqual(count([], [inline(BOT, AFTER, HEAD), inline(BOT, AFTER, OLD)]), {
      inline: 1,
      summaries: 0
    });
  });

  it('refuses a start time that is not a time', () => {
    assert.throws(() =>
      findReview({
        issueComments: [],
        reviewComments: [],
        reviewer: BOT,
        headSha: HEAD,
        startedAt: ''
      })
    );
  });
});

describe('verdictBody', () => {
  it('names the head commit', () => {
    const body = verdictBody({ headSha: HEAD, inline: 2, summaries: 0 });
    assert.ok(body.startsWith(MARKER));
    assert.match(body, new RegExp(HEAD));
  });
});

describe('main', () => {
  let server;
  let api;
  let issueComments;
  let reviewComments;
  let posted;

  beforeEach(async () => {
    issueComments = [];
    reviewComments = [];
    posted = [];
    server = createServer((request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        const path = new URL(request.url, 'http://x').pathname;
        response.setHeader('content-type', 'application/json');
        if (request.method === 'POST' && path === '/repos/o/r/issues/7/comments') {
          posted.push(JSON.parse(body).body);
          response.statusCode = 201;
          response.end('{}');
        } else if (path === '/repos/o/r/issues/7/comments') {
          response.end(JSON.stringify(issueComments));
        } else if (path === '/repos/o/r/pulls/7/comments') {
          response.end(JSON.stringify(reviewComments));
        } else {
          response.statusCode = 404;
          response.end('{}');
        }
      });
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    api = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(() => new Promise((done) => server.close(done)));

  const env = (extra = {}) => ({
    GITHUB_API_URL: api,
    GITHUB_TOKEN: 't',
    REPOSITORY: 'o/r',
    PULL_REQUEST_NUMBER: '7',
    HEAD_SHA: HEAD,
    STARTED_AT: START,
    ...extra
  });

  it('fails and posts nothing when the run left no review', async () => {
    issueComments = [issue(BOT, BEFORE, '## Code review\n\nNo issues found.')];
    assert.equal(await main(env()), 1);
    assert.deepEqual(posted, []);
  });

  it('passes and posts a verdict naming the head when the run left a summary', async () => {
    issueComments = [issue(BOT, AFTER, '## Code review\n\nNo issues found.')];
    assert.equal(await main(env()), 0);
    assert.equal(posted.length, 1);
    assert.match(posted[0], new RegExp(HEAD));
  });

  it('passes when the run left inline comments on the head', async () => {
    reviewComments = [inline(BOT, AFTER, HEAD)];
    assert.equal(await main(env()), 0);
    assert.equal(posted.length, 1);
  });

  it('refuses a head that is not a full commit SHA', async () => {
    await assert.rejects(main(env({ HEAD_SHA: 'abc' })));
  });
});
