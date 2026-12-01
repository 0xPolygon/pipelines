import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import type { FetchLike } from '../src/pin-resolver.ts';

import { deriveProfile } from '../src/canonical.ts';
import { collectPinnedShas, resolveScannedPins } from '../src/pin-collection.ts';
import { scanRepo } from '../src/repo-scan.ts';
import { parseWorkflow } from '../src/workflow-model.ts';

const suite = (name: string, body: () => void): void => {
  void describe(name, body);
};
const test = (name: string, body: () => void | Promise<void>): void => {
  void it(name, body);
};

const fixtures = join(import.meta.dirname, 'fixtures');
const entry = join(import.meta.dirname, '../src/index.ts');
const stub = join(import.meta.dirname, 'helpers/stub-fetch.mjs');
const read = (name: string) =>
  parseWorkflow({ file: name, text: readFileSync(join(fixtures, 'canonical/pr2', name), 'utf8') });
const profile = deriveProfile({
  trigger: read('apps-npm-release-trigger.yml'),
  release: read('apps-npm-release.yml')
});
const template = readFileSync(join(fixtures, 'shared-caller/pass-canonical-shape.yml'), 'utf8');

const scratch: string[] = [];
after(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'wiring-'));
  scratch.push(dir);
  return dir;
};

const SHA = 'c'.repeat(40);
const MARKER = 'tok-MARKER-9f3a7c';

/** A repository whose one caller calls `target` (default: the shared workflow) at `ref`. */
const repoCalling = ({ ref, target }: { ref: string; target?: string }): string => {
  const root = tmp();
  mkdirSync(join(root, '.github/workflows'), { recursive: true });
  const text = template.replace(
    /uses: \S+apps-npm-release\.yml@\S+/,
    `uses: ${target ?? '0xPolygon/pipelines/.github/workflows/apps-npm-release.yml'}@${ref}`
  );
  assert.ok(text.includes(`@${ref}`));
  writeFileSync(join(root, '.github/workflows/caller.yml'), text);
  return root;
};

const collect = (root: string) =>
  collectPinnedShas({ scanned: scanRepo({ root, repository: 'example-org/example' }), profile });

suite('collectPinnedShas', () => {
  test('collects a full SHA pinned on the shared workflow', () => {
    assert.deepEqual([...collect(repoCalling({ ref: SHA }))], [SHA]);
  });

  test('matches the owner and repository case-insensitively, as the rule does', () => {
    const root = repoCalling({
      ref: SHA,
      target: '0xpolygon/PIPELINES/.github/workflows/apps-npm-release.yml'
    });
    assert.deepEqual([...collect(root)], [SHA]);
  });

  test('collects nothing for a branch ref', () => {
    assert.equal(collect(repoCalling({ ref: 'main' })).size, 0);
  });

  test('skips a pipelines repository of another owner', () => {
    const root = repoCalling({
      ref: SHA,
      target: 'someone-else/pipelines/.github/workflows/apps-npm-release.yml'
    });
    assert.equal(collect(root).size, 0);
  });

  test('skips the archived repository, which the rule rejects without a lookup', () => {
    const root = repoCalling({
      ref: SHA,
      target: '0xPolygon/apps-team-workflows/.github/workflows/apps-npm-release.yml'
    });
    assert.equal(collect(root).size, 0);
  });
});

/** Replies "ahead" to every compare and the merge to every pull-request lookup and records the URLs. */
const aheadFetch = (): { fetchFn: FetchLike; urls: string[] } => {
  const urls: string[] = [];
  const fetchFn: FetchLike = (url) => {
    urls.push(url);
    const sha = /\/commits\/([0-9a-f]{40})\/pulls/.exec(url)?.[1];
    const body =
      sha === undefined
        ? { status: 'ahead' }
        : [
            {
              merged_at: '2026-01-01T00:00:00Z',
              base: { ref: 'main', repo: { full_name: '0xPolygon/pipelines' } },
              merge_commit_sha: sha
            }
          ];
    return Promise.resolve({ status: 200, json: () => Promise.resolve(body) });
  };
  return { fetchFn, urls };
};

suite('resolveScannedPins', () => {
  test('returns a verified verdict for a SHA-pinned caller (an empty collection would not)', async () => {
    const scanned = scanRepo({
      root: repoCalling({ ref: SHA }),
      repository: 'example-org/example'
    });
    const { fetchFn, urls } = aheadFetch();
    const pins = await resolveScannedPins({ scanned, profile, fetchFn });
    assert.deepEqual(pins.get(SHA), { kind: 'verified' });
    assert.equal(urls.length, 3);
  });

  test('makes no request when nothing is SHA-pinned', async () => {
    const scanned = scanRepo({
      root: repoCalling({ ref: 'main' }),
      repository: 'example-org/example'
    });
    const { fetchFn, urls } = aheadFetch();
    assert.equal((await resolveScannedPins({ scanned, profile, fetchFn })).size, 0);
    assert.equal(urls.length, 0);
  });

  test('the token reaches the fetch and never the console or process streams, even on errors', async () => {
    const scanned = scanRepo({
      root: repoCalling({ ref: SHA }),
      repository: 'example-org/example'
    });
    const seen: string[] = [];
    const spy = (name: 'log' | 'info' | 'warn' | 'error' | 'debug') => {
      const original = console[name];
      console[name] = (...args: unknown[]) => void seen.push(args.map(String).join(' '));
      return () => {
        console[name] = original;
      };
    };
    const restoreConsole = (['log', 'info', 'warn', 'error', 'debug'] as const).map(spy);
    const out = process.stdout.write;
    const err = process.stderr.write;
    const capture = ((chunk: unknown) => {
      seen.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    process.stdout.write = capture;
    process.stderr.write = capture;
    let headerSeen = false;
    try {
      const fetchFn: FetchLike = (_url, init) => {
        headerSeen = init.headers['authorization'] === `Bearer ${MARKER}`;
        return Promise.reject(new Error(`boom ${init.headers['authorization'] ?? ''}`));
      };
      await resolveScannedPins({ scanned, profile, token: MARKER, fetchFn });
    } finally {
      process.stdout.write = out;
      process.stderr.write = err;
      for (const restore of restoreConsole) restore();
    }
    assert.ok(headerSeen, 'the token was sent to the fetch');
    assert.deepEqual(
      seen.filter((line) => line.includes(MARKER)),
      []
    );
  });
});

const canonicalDir = (() => {
  const dir = tmp();
  mkdirSync(join(dir, '.github/workflows'), { recursive: true });
  for (const name of ['apps-npm-release-trigger.yml', 'apps-npm-release.yml']) {
    cpSync(join(fixtures, 'canonical/pr2', name), join(dir, '.github/workflows', name));
  }
  return dir;
})();

/** Runs the real entry point with the network replaced by the preloaded stub. */
const runCli = ({ root, mode }: { root: string; mode: 'ahead' | 'throw' | 'hang' }) => {
  const dir = tmp();
  const json = join(dir, 'out.json');
  const summary = join(dir, 'summary.md');
  const log = join(dir, 'requests.log');
  const r = spawnSync(
    process.execPath,
    [
      '--import',
      stub,
      entry,
      '--root',
      root,
      '--canonical-dir',
      canonicalDir,
      '--default-branch',
      'main',
      '--repository',
      'example-org/example',
      '--today',
      '2026-11-16',
      '--json',
      json
    ],
    {
      encoding: 'utf8',
      env: {
        PATH: process.env['PATH'] ?? '',
        RC_GITHUB_TOKEN: MARKER,
        GITHUB_STEP_SUMMARY: summary,
        RC_STUB_MODE: mode,
        RC_STUB_LOG: log
      }
    }
  );
  const file = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '');
  return { r, json: file(json), summary: file(summary), requests: file(log) };
};

suite('entry point pin wiring', () => {
  test('a SHA-pinned caller is resolved and its verdict reaches the rule (exit 0)', () => {
    const { r, requests } = runCli({ root: repoCalling({ ref: SHA }), mode: 'ahead' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(requests.trim().split('\n').length, 3);
  });

  test('a run whose main() never settles exits 2, not 0', () => {
    const { r } = runCli({ root: repoCalling({ ref: SHA }), mode: 'hang' });
    assert.equal(r.status, 2, r.stdout + r.stderr);
  });

  test('the token appears in no output channel on the success path', () => {
    const { r, json, summary } = runCli({ root: repoCalling({ ref: SHA }), mode: 'ahead' });
    for (const channel of [r.stdout, r.stderr, json, summary]) assert.ok(!channel.includes(MARKER));
  });

  test('the token appears in no output channel when the request fails, and the run fails closed', () => {
    const { r, json, summary, requests } = runCli({
      root: repoCalling({ ref: SHA }),
      mode: 'throw'
    });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(requests.length > 0, 'a request was attempted');
    for (const channel of [r.stdout, r.stderr, json, summary]) assert.ok(!channel.includes(MARKER));
  });
});
