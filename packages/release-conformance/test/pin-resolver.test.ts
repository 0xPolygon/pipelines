import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { FetchLike } from '../src/pin-resolver.ts';

import { RELEASE_PIN_FLOOR_SHA } from '../src/canonical.ts';
import { resolvePins } from '../src/pin-resolver.ts';

const suite = (name: string, body: () => void): void => {
  void describe(name, body);
};
const test = (name: string, body: () => Promise<void>): void => {
  void it(name, body);
};

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const BASE = 'https://api.github.com/repos/0xPolygon/pipelines/compare';

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | Error | 'hang';

/** A fake fetch answering by URL; records every request. */
const fake = (replies: Record<string, Reply>) => {
  const calls: { url: string; headers: Record<string, string>; redirect: string }[] = [];
  const fetchFn: FetchLike = (url, init) => {
    calls.push({ url, headers: init.headers, redirect: init.redirect });
    const reply = replies[url];
    if (reply === undefined) return Promise.reject(new Error(`unexpected ${url}`));
    if (reply === 'hang') {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError'))
        );
      });
    }
    if (reply instanceof Error) return Promise.reject(reply);
    const headers = reply.headers ?? {};
    return Promise.resolve({
      status: reply.status,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      json: () => Promise.resolve(reply.body)
    });
  };
  return { fetchFn, calls };
};

const ok = (status: string): Reply => ({ status: 200, body: { status } });
const mainUrl = (sha: string) => `${BASE}/${sha}...main`;
const floorUrl = (sha: string) => `${BASE}/${RELEASE_PIN_FLOOR_SHA}...${sha}`;

suite('resolvePins', () => {
  test('uses the compare URLs, a generic user agent and the JSON accept header', async () => {
    const { fetchFn, calls } = fake({
      [mainUrl(SHA_A)]: ok('ahead'),
      [floorUrl(SHA_A)]: ok('ahead')
    });
    const pins = await resolvePins({ shas: [SHA_A], fetchFn });
    assert.deepEqual(pins.get(SHA_A), { kind: 'verified' });
    assert.deepEqual(calls.map((c) => c.url).sort(), [mainUrl(SHA_A), floorUrl(SHA_A)].sort());
    for (const call of calls) {
      assert.equal(call.headers['accept'], 'application/vnd.github+json');
      assert.equal(call.headers['user-agent'], 'release-conformance');
      assert.equal(call.headers['authorization'], undefined);
    }
  });

  test('a SHA pinned by two jobs is requested once: two requests, not four', async () => {
    const { fetchFn, calls } = fake({
      [mainUrl(SHA_A)]: ok('identical'),
      [floorUrl(SHA_A)]: ok('identical')
    });
    await resolvePins({ shas: [SHA_A, SHA_A], fetchFn });
    assert.equal(calls.length, 2);
  });

  test('two distinct SHAs make four requests', async () => {
    const { fetchFn, calls } = fake({
      [mainUrl(SHA_A)]: ok('ahead'),
      [floorUrl(SHA_A)]: ok('ahead'),
      [mainUrl(SHA_B)]: ok('ahead'),
      [floorUrl(SHA_B)]: ok('ahead')
    });
    await resolvePins({ shas: [SHA_A, SHA_B, SHA_A], fetchFn });
    assert.equal(calls.length, 4);
  });

  test('sends the token only when one is given', async () => {
    const { fetchFn, calls } = fake({
      [mainUrl(SHA_A)]: ok('ahead'),
      [floorUrl(SHA_A)]: ok('ahead')
    });
    await resolvePins({ shas: [SHA_A], fetchFn, token: 't0k' });
    assert.ok(calls.every((c) => c.headers['authorization'] === 'Bearer t0k'));
  });

  for (const status of ['diverged', 'behind']) {
    test(`${status} from sha...main is not on main`, async () => {
      const { fetchFn } = fake({ [mainUrl(SHA_A)]: ok(status), [floorUrl(SHA_A)]: ok('ahead') });
      assert.deepEqual((await resolvePins({ shas: [SHA_A], fetchFn })).get(SHA_A), {
        kind: 'not-on-main'
      });
    });
  }

  test('behind from floor...sha is older than the floor', async () => {
    const { fetchFn } = fake({ [mainUrl(SHA_A)]: ok('ahead'), [floorUrl(SHA_A)]: ok('behind') });
    assert.deepEqual((await resolvePins({ shas: [SHA_A], fetchFn })).get(SHA_A), {
      kind: 'older-than-floor'
    });
  });

  const failures: { name: string; reply: Reply; reason: RegExp }[] = [
    { name: '404', reply: { status: 404 }, reason: /HTTP 404/ },
    { name: '403 rate limit', reply: { status: 403 }, reason: /HTTP 403/ },
    { name: 'network error', reply: new TypeError('fetch failed'), reason: /TypeError/ },
    { name: 'malformed body', reply: { status: 200, body: 'nope' }, reason: /unexpected response/ },
    { name: 'unknown status', reply: ok('weird'), reason: /unexpected response/ }
  ];
  for (const { name, reply, reason } of failures) {
    test(`${name} is unverifiable`, async () => {
      const { fetchFn } = fake({ [mainUrl(SHA_A)]: ok('ahead'), [floorUrl(SHA_A)]: reply });
      const verdict = (await resolvePins({ shas: [SHA_A], fetchFn })).get(SHA_A);
      assert.equal(verdict?.kind, 'unverifiable');
      assert.match(verdict?.kind === 'unverifiable' ? verdict.reason : '', reason);
    });
  }

  test('a request that never answers times out and is unverifiable', async () => {
    const { fetchFn } = fake({ [mainUrl(SHA_A)]: 'hang', [floorUrl(SHA_A)]: ok('ahead') });
    const verdict = (await resolvePins({ shas: [SHA_A], fetchFn, timeoutMs: 20 })).get(SHA_A);
    assert.equal(verdict?.kind, 'unverifiable');
    assert.match(verdict?.kind === 'unverifiable' ? verdict.reason : '', /timed out after 20 ms/);
  });

  test('a definite rejection wins over an error on the other compare', async () => {
    const { fetchFn } = fake({
      [mainUrl(SHA_A)]: { status: 500 },
      [floorUrl(SHA_A)]: ok('behind')
    });
    assert.deepEqual((await resolvePins({ shas: [SHA_A], fetchFn })).get(SHA_A), {
      kind: 'older-than-floor'
    });
  });

  test('every request goes to the compare endpoint on api.github.com with redirects refused', async () => {
    const { fetchFn, calls } = fake({
      [mainUrl(SHA_A)]: ok('ahead'),
      [floorUrl(SHA_A)]: ok('ahead')
    });
    await resolvePins({ shas: [SHA_A], fetchFn, token: 't0k' });
    assert.equal(calls.length, 2);
    for (const call of calls) {
      const url = new URL(call.url);
      assert.equal(url.origin, 'https://api.github.com');
      assert.ok(url.pathname.startsWith('/repos/0xPolygon/pipelines/compare/'));
      assert.equal(call.redirect, 'error');
    }
  });

  test('the Authorization header is present only when a token is set', async () => {
    const replies = { [mainUrl(SHA_A)]: ok('ahead'), [floorUrl(SHA_A)]: ok('ahead') };
    const withToken = fake(replies);
    await resolvePins({ shas: [SHA_A], fetchFn: withToken.fetchFn, token: 't0k' });
    assert.ok(withToken.calls.every((c) => c.headers['authorization'] === 'Bearer t0k'));
    const without = fake(replies);
    await resolvePins({ shas: [SHA_A], fetchFn: without.fetchFn });
    assert.ok(without.calls.every((c) => !('authorization' in c.headers)));
  });

  for (const status of [301, 302, 307]) {
    test(`a ${status} response fails closed`, async () => {
      const { fetchFn } = fake({ [mainUrl(SHA_A)]: { status }, [floorUrl(SHA_A)]: ok('ahead') });
      const verdict = (await resolvePins({ shas: [SHA_A], fetchFn, token: 't0k' })).get(SHA_A);
      assert.equal(verdict?.kind, 'unverifiable');
      assert.match(verdict?.kind === 'unverifiable' ? verdict.reason : '', /redirect/);
    });
  }

  const limited: { name: string; reply: Reply }[] = [
    {
      name: '403 with remaining 0',
      reply: { status: 403, headers: { 'x-ratelimit-remaining': '0' } }
    },
    { name: '429 with retry-after', reply: { status: 429, headers: { 'retry-after': '30' } } },
    {
      name: '403 with a rate limit body',
      reply: { status: 403, body: { message: 'API rate limit exceeded' } }
    }
  ];
  for (const { name, reply } of limited) {
    test(`${name} names the rate limit and says a re-run clears it`, async () => {
      const { fetchFn } = fake({ [mainUrl(SHA_A)]: reply, [floorUrl(SHA_A)]: ok('ahead') });
      const verdict = (await resolvePins({ shas: [SHA_A], fetchFn })).get(SHA_A);
      assert.equal(verdict?.kind, 'unverifiable');
      const reason = verdict?.kind === 'unverifiable' ? verdict.reason : '';
      assert.match(reason, /rate limit/);
      assert.match(reason, /re-run clears it/);
    });
  }

  test('a plain 403 is not called a rate limit but still fails closed', async () => {
    const { fetchFn } = fake({
      [mainUrl(SHA_A)]: { status: 403, body: { message: 'Forbidden' } },
      [floorUrl(SHA_A)]: ok('ahead')
    });
    const verdict = (await resolvePins({ shas: [SHA_A], fetchFn })).get(SHA_A);
    assert.equal(verdict?.kind, 'unverifiable');
    assert.doesNotMatch(verdict?.kind === 'unverifiable' ? verdict.reason : '', /rate limit/);
  });

  test('the token never appears in a verdict', async () => {
    const { fetchFn } = fake({ [mainUrl(SHA_A)]: { status: 500 }, [floorUrl(SHA_A)]: ok('ahead') });
    const pins = await resolvePins({ shas: [SHA_A], fetchFn, token: 'sekrit-value' });
    assert.ok(!JSON.stringify([...pins]).includes('sekrit-value'));
  });
});
