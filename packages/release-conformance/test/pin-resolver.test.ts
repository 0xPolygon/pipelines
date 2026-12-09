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
  // Unless a test supplies its own, the pull-request lookup answers with the merge commit itself.
  const pulls = (url: string): Reply | undefined => {
    const sha = /\/commits\/([0-9a-f]{40})\/pulls\?per_page=100$/.exec(url)?.[1];
    return sha === undefined ? undefined : mergedInto(sha);
  };
  const calls: { url: string; headers: Record<string, string>; redirect: string }[] = [];
  const fetchFn: FetchLike = (url, init) => {
    calls.push({ url, headers: init.headers, redirect: init.redirect });
    const reply = replies[url] ?? pulls(url);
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

const pullsUrl = (sha: string) =>
  `${BASE.replace('/compare', '')}/commits/${sha}/pulls?per_page=100`;
const pr = (over: Record<string, unknown>) => ({
  merged_at: '2026-01-01T00:00:00Z',
  base: { ref: 'main', repo: { full_name: '0xPolygon/pipelines' } },
  merge_commit_sha: 'x',
  ...over
});
const mergedInto = (sha: string): Reply => ({ status: 200, body: [pr({ merge_commit_sha: sha })] });
const ok = (status: string): Reply => ({ status: 200, body: { status } });
const mainUrl = (sha: string) => `${BASE}/${sha}...main?per_page=1`;
const floorUrl = (sha: string) => `${BASE}/${RELEASE_PIN_FLOOR_SHA}...${sha}?per_page=1`;

suite('resolvePins', () => {
  test('uses the compare URLs, a generic user agent and the JSON accept header', async () => {
    const { fetchFn, calls } = fake({
      [mainUrl(SHA_A)]: ok('ahead'),
      [floorUrl(SHA_A)]: ok('ahead')
    });
    const pins = await resolvePins({ shas: [SHA_A], fetchFn });
    assert.deepEqual(pins.get(SHA_A), { kind: 'verified' });
    assert.deepEqual(
      calls.map((c) => c.url).sort(),
      [mainUrl(SHA_A), floorUrl(SHA_A), pullsUrl(SHA_A)].sort()
    );
    for (const call of calls) {
      assert.equal(call.headers['accept'], 'application/vnd.github+json');
      assert.equal(call.headers['user-agent'], 'release-conformance');
      assert.equal(call.headers['authorization'], undefined);
    }
  });

  test('a SHA pinned by two jobs is requested once: three requests, not six', async () => {
    const { fetchFn, calls } = fake({
      [mainUrl(SHA_A)]: ok('identical'),
      [floorUrl(SHA_A)]: ok('identical')
    });
    await resolvePins({ shas: [SHA_A, SHA_A], fetchFn });
    assert.equal(calls.length, 3);
  });

  test('two distinct SHAs make six requests', async () => {
    const { fetchFn, calls } = fake({
      [mainUrl(SHA_A)]: ok('ahead'),
      [floorUrl(SHA_A)]: ok('ahead'),
      [mainUrl(SHA_B)]: ok('ahead'),
      [floorUrl(SHA_B)]: ok('ahead')
    });
    await resolvePins({ shas: [SHA_A, SHA_B, SHA_A], fetchFn });
    assert.equal(calls.length, 6);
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

  // The floor is the merge that added the attestation control. Literal SHAs and URLs, not the
  // exported constant, so moving the constant back fails these.
  const ATTESTATION_MERGE = '657b133eca35de04127d006dfe2dfd36264c5e2f';
  const BEFORE_ATTESTATION = '04f6373c6a0197562386116d2c1b0f4139be18e7';

  test('a pin at the attestation merge is verified', async () => {
    const { fetchFn } = fake({
      [`${BASE}/${ATTESTATION_MERGE}...main?per_page=1`]: ok('ahead'),
      [`${BASE}/${ATTESTATION_MERGE}...${ATTESTATION_MERGE}?per_page=1`]: ok('identical')
    });
    assert.deepEqual(
      (await resolvePins({ shas: [ATTESTATION_MERGE], fetchFn })).get(ATTESTATION_MERGE),
      {
        kind: 'verified'
      }
    );
  });

  test('a pin from before the attestation merge is older than the floor', async () => {
    const { fetchFn } = fake({
      [`${BASE}/${BEFORE_ATTESTATION}...main?per_page=1`]: ok('ahead'),
      [`${BASE}/${ATTESTATION_MERGE}...${BEFORE_ATTESTATION}?per_page=1`]: ok('behind')
    });
    assert.deepEqual(
      (await resolvePins({ shas: [BEFORE_ATTESTATION], fetchFn })).get(BEFORE_ATTESTATION),
      { kind: 'older-than-floor' }
    );
  });

  const failures: { name: string; reply: Reply; reason: RegExp }[] = [
    { name: '404', reply: { status: 404 }, reason: /HTTP 404/ },
    { name: '403 rate limit', reply: { status: 403 }, reason: /HTTP 403/ },
    {
      name: 'network error',
      reply: new TypeError('fetch failed'),
      reason: /redirect refused or network error/
    },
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

  test('a definite not-on-main wins over an error on the floor compare', async () => {
    const { fetchFn } = fake({
      [mainUrl(SHA_A)]: ok('diverged'),
      [floorUrl(SHA_A)]: { status: 500 }
    });
    assert.deepEqual((await resolvePins({ shas: [SHA_A], fetchFn })).get(SHA_A), {
      kind: 'not-on-main'
    });
  });

  test('an errored main compare is never reported as older than the floor', async () => {
    const { fetchFn } = fake({
      [mainUrl(SHA_A)]: { status: 500 },
      [floorUrl(SHA_A)]: ok('behind')
    });
    const verdict = (await resolvePins({ shas: [SHA_A], fetchFn })).get(SHA_A);
    assert.equal(verdict?.kind, 'unverifiable');
  });

  test('a refused redirect is told apart from a network error', async () => {
    const refused = new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
    const { fetchFn } = fake({ [mainUrl(SHA_A)]: refused, [floorUrl(SHA_A)]: ok('ahead') });
    const verdict = (await resolvePins({ shas: [SHA_A], fetchFn })).get(SHA_A);
    assert.equal(verdict?.kind === 'unverifiable' ? verdict.reason : '', 'redirect refused');
  });

  for (const bad of [
    '../../other/repo/compare/a',
    'A'.repeat(40),
    'a'.repeat(39),
    `${'a'.repeat(40)}\n`,
    'main'
  ]) {
    test(`a non-SHA value ${JSON.stringify(bad)} is unverifiable and causes no request`, async () => {
      const { fetchFn, calls } = fake({});
      const verdict = (await resolvePins({ shas: [bad], fetchFn, token: 't0k' })).get(bad);
      assert.equal(verdict?.kind, 'unverifiable');
      assert.equal(calls.length, 0);
    });
  }

  test('a malformed floor makes every pin unverifiable with no request', async () => {
    const { fetchFn, calls } = fake({});
    const verdict = (await resolvePins({ shas: [SHA_A], fetchFn, floor: '../x' })).get(SHA_A);
    assert.equal(verdict?.kind, 'unverifiable');
    assert.equal(calls.length, 0);
  });

  test('above the distinct-SHA cap every pin is rejected with a clear reason and no request', async () => {
    const { fetchFn, calls } = fake({});
    const shas = Array.from({ length: 21 }, (_, i) => i.toString(16).padStart(40, '0'));
    const pins = await resolvePins({ shas, fetchFn });
    assert.equal(calls.length, 0);
    assert.equal(pins.size, 21);
    for (const verdict of pins.values()) {
      assert.equal(verdict.kind, 'unverifiable');
      assert.match(verdict.kind === 'unverifiable' ? verdict.reason : '', /more than 20 distinct/);
    }
  });

  test('exactly the cap is still resolved', async () => {
    const shas = Array.from({ length: 20 }, (_, i) => i.toString(16).padStart(40, '0'));
    const replies: Record<string, Reply> = {};
    for (const sha of shas) {
      replies[mainUrl(sha)] = ok('ahead');
      replies[floorUrl(sha)] = ok('ahead');
    }
    const { fetchFn, calls } = fake(replies);
    const pins = await resolvePins({ shas, fetchFn });
    assert.equal(calls.length, 60);
    assert.ok([...pins.values()].every((v) => v.kind === 'verified'));
  });

  test('every request goes to the shared repository on api.github.com with redirects refused', async () => {
    const { fetchFn, calls } = fake({
      [mainUrl(SHA_A)]: ok('ahead'),
      [floorUrl(SHA_A)]: ok('ahead')
    });
    await resolvePins({ shas: [SHA_A], fetchFn, token: 't0k' });
    assert.equal(calls.length, 3);
    for (const call of calls) {
      const url = new URL(call.url);
      assert.equal(url.origin, 'https://api.github.com');
      assert.ok(url.pathname.startsWith('/repos/0xPolygon/pipelines/'));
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

  const merged = (over: Record<string, unknown> = {}): Reply => ({
    status: 200,
    body: [pr({ merge_commit_sha: SHA_A, ...over })]
  });
  const verdictFor = async (reply: Reply) => {
    const { fetchFn } = fake({
      [mainUrl(SHA_A)]: ok('ahead'),
      [floorUrl(SHA_A)]: ok('ahead'),
      [pullsUrl(SHA_A)]: reply
    });
    return (await resolvePins({ shas: [SHA_A], fetchFn })).get(SHA_A);
  };

  test('the merge commit of a merged pull request into main is accepted', async () => {
    assert.deepEqual(await verdictFor(merged()), { kind: 'verified' });
  });

  test('the base repository name is compared case-insensitively', async () => {
    assert.deepEqual(
      await verdictFor(
        merged({ base: { ref: 'main', repo: { full_name: '0XPOLYGON/Pipelines' } } })
      ),
      { kind: 'verified' }
    );
  });

  test('the merge commit SHA is compared case-insensitively', async () => {
    assert.deepEqual(await verdictFor(merged({ merge_commit_sha: SHA_A.toUpperCase() })), {
      kind: 'verified'
    });
  });

  const rejected: { name: string; reply: Reply }[] = [
    {
      name: 'a mid-branch commit (the pull request merge commit differs)',
      reply: merged({ merge_commit_sha: SHA_B })
    },
    { name: 'a direct push (no pull request)', reply: { status: 200, body: [] } },
    { name: 'an unmerged pull request', reply: merged({ merged_at: null }) },
    { name: 'a pull request into another base', reply: merged({ base: { ref: 'dev' } }) },
    { name: 'a pull request with no base', reply: merged({ base: undefined }) },
    {
      name: 'a fork pull request into the fork main with a matching merge commit',
      reply: merged({ base: { ref: 'main', repo: { full_name: 'someone/pipelines' } } })
    },
    { name: 'a pull request with no base repo', reply: merged({ base: { ref: 'main' } }) }
  ];
  for (const { name, reply } of rejected) {
    test(`${name} is rejected as not a merge commit`, async () => {
      assert.deepEqual(await verdictFor(reply), { kind: 'not-merge-commit' });
    });
  }

  const unknown: { name: string; reply: Reply }[] = [
    { name: 'an API error', reply: { status: 500 } },
    { name: 'a 404', reply: { status: 404 } },
    { name: 'a redirect', reply: { status: 302 } },
    { name: 'a network error', reply: new TypeError('fetch failed') },
    { name: 'an object body', reply: { status: 200, body: { message: 'x' } } },
    { name: 'a null body', reply: { status: 200, body: null } },
    {
      name: 'a full page with no match',
      reply: {
        status: 200,
        body: Array.from({ length: 100 }, () => pr({ merge_commit_sha: SHA_B }))
      }
    }
  ];
  for (const { name, reply } of unknown) {
    test(`${name} on the pull-request lookup fails closed as unverifiable`, async () => {
      assert.equal((await verdictFor(reply))?.kind, 'unverifiable');
    });
  }

  test('a match on a full page is still accepted', async () => {
    const body = [
      ...Array.from({ length: 99 }, () => pr({ merge_commit_sha: SHA_B })),
      pr({ merge_commit_sha: SHA_A })
    ];
    assert.deepEqual(await verdictFor({ status: 200, body }), { kind: 'verified' });
  });
});
