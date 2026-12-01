import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import type { PinVerdict, RuleContext } from '../src/types.ts';

import { RELEASE_PIN_FLOOR_SHA, deriveProfile } from '../src/canonical.ts';
import { scanRepo } from '../src/repo-scan.ts';
import { checkSharedCaller } from '../src/rules/shared-caller.ts';
import { parseWorkflow } from '../src/workflow-model.ts';

const suite = (name: string, body: () => void): void => {
  void describe(name, body);
};
const test = (name: string, body: () => void): void => {
  void it(name, body);
};

const fixtures = join(import.meta.dirname, 'fixtures');
const read = (name: string) =>
  parseWorkflow({
    file: name,
    text: readFileSync(join(fixtures, 'canonical/pr2', name), 'utf8')
  });
const profile = deriveProfile({
  trigger: read('apps-npm-release-trigger.yml'),
  release: read('apps-npm-release.yml')
});
const template = readFileSync(join(fixtures, 'shared-caller/pass-canonical-shape.yml'), 'utf8');

const scratch: string[] = [];
after(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

const SHA = 'c'.repeat(40);

/** The messages of the `caller/callee` findings for a canonical caller pinned at `ref`. */
const calleeMessages = ({
  ref,
  pins
}: {
  ref: string;
  pins?: Map<string, PinVerdict>;
}): string[] => {
  const root = mkdtempSync(join(tmpdir(), 'pin-'));
  scratch.push(root);
  mkdirSync(join(root, '.github/workflows'), { recursive: true });
  const text = template.replace(/(apps-npm-release\.yml)@\S+/, `$1@${ref}`);
  assert.ok(text.includes(`@${ref}`), 'the fixture ref was replaced');
  writeFileSync(join(root, '.github/workflows/caller.yml'), text);
  const [file] = scanRepo({ root }).files;
  assert.ok(file);
  const context: RuleContext = {
    defaultBranch: 'main',
    repository: 'example-org/example',
    today: '2026-11-15',
    ...(pins === undefined ? {} : { pins })
  };
  return checkSharedCaller({ model: file.model, scan: file, profile, context })
    .filter((f) => f.ruleId === 'caller/callee')
    .map((f) => f.message);
};

const pinned = (verdict: PinVerdict) => new Map([[SHA, verdict]]);

suite('caller/callee with a commit SHA pin', () => {
  test('@main passes', () => {
    assert.deepEqual(calleeMessages({ ref: 'main' }), []);
  });

  test('a verified full SHA passes', () => {
    assert.deepEqual(calleeMessages({ ref: SHA, pins: pinned({ kind: 'verified' }) }), []);
  });

  test('the floor itself passes when it resolves as verified', () => {
    assert.deepEqual(
      calleeMessages({
        ref: RELEASE_PIN_FLOOR_SHA,
        pins: new Map([[RELEASE_PIN_FLOOR_SHA, { kind: 'verified' }]])
      }),
      []
    );
  });

  for (const ref of [
    '0123456',
    'v1',
    'v1.2.3',
    'develop',
    'C'.repeat(40),
    'c'.repeat(39),
    'c'.repeat(41)
  ]) {
    test(`${ref} is rejected and the message names the accepted forms`, () => {
      const messages = calleeMessages({ ref, pins: pinned({ kind: 'verified' }) });
      assert.equal(messages.length, 1);
      assert.match(messages[0] ?? '', /`@main`/);
      assert.match(messages[0] ?? '', /full commit SHA/);
      assert.match(messages[0] ?? '', new RegExp(RELEASE_PIN_FLOOR_SHA.slice(0, 7)));
    });
  }

  test('a SHA not on main says so', () => {
    const [message] = calleeMessages({ ref: SHA, pins: pinned({ kind: 'not-on-main' }) });
    assert.match(message ?? '', /not on the shared workflow repository's main branch/);
  });

  test('a SHA older than the floor says so', () => {
    const [message] = calleeMessages({ ref: SHA, pins: pinned({ kind: 'older-than-floor' }) });
    assert.match(message ?? '', /older than the required floor/);
  });

  for (const reason of [
    'HTTP 404',
    'HTTP 403',
    'TypeError',
    'timed out after 10000 ms',
    'unexpected response body'
  ]) {
    test(`unverifiable (${reason}) fails closed and says @main always passes`, () => {
      const [message] = calleeMessages({
        ref: SHA,
        pins: pinned({ kind: 'unverifiable', reason })
      });
      assert.match(message ?? '', /could not be verified/);
      assert.ok((message ?? '').includes(reason));
      assert.match(message ?? '', /`@main` always passes/);
    });
  }

  test('a SHA missing from the map is an error', () => {
    const [message] = calleeMessages({ ref: SHA, pins: new Map() });
    assert.match(message ?? '', /could not be verified/);
  });

  test('no map at all is an error', () => {
    assert.equal(calleeMessages({ ref: SHA }).length, 1);
  });
});
