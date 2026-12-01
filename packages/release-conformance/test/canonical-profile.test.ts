import { strict as assert } from 'node:assert';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import type { Profile } from '../src/types.ts';

import { runChecks } from '../src/engine.ts';
import { scanRepo } from '../src/repo-scan.ts';
import {
  liveProfile,
  liveWorkflows,
  profileFrom,
  RELEASE,
  skeletonProfile,
  TRIGGER
} from './helpers/live-profile.ts';

const suite = (name: string, body: () => void): void => {
  void describe(name, body);
};
const test = (name: string, body: () => void): void => {
  void it(name, body);
};

const fixtures = join(import.meta.dirname, 'fixtures');

const scratch: string[] = [];
after(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

const readExpected = (name: string): Profile =>
  JSON.parse(readFileSync(join(fixtures, 'expected-profiles', name), 'utf8')) as Profile;

/** The live shape (on main), and the attestation shape that a skeleton stands in for until it lands. */
const expectedLive = readExpected('npm-release.json');
const expectedAttestation = readExpected('npm-release.pr2.json');

suite('canonical profile', () => {
  test('the profile derived from the live trigger and release workflow equals the committed one', () => {
    // Failing here means the live workflow changed shape: update
    // fixtures/expected-profiles/npm-release.json on purpose, in the same change.
    assert.deepEqual(liveProfile(), expectedLive);
  });

  test('the committed attestation profile is the one derived from its skeleton', () => {
    assert.deepEqual(skeletonProfile(), expectedAttestation);
  });

  test('the two committed profiles differ only in the attestation floor', () => {
    const { floor: floor1, ...rest1 } = expectedLive;
    const { floor: floor2, ...rest2 } = expectedAttestation;
    assert.deepEqual(rest1, rest2);
    assert.deepEqual(floor2, { ...floor1, attestations: 'write' });
  });

  // The live shape is the only one that must carry `version_script`; a release workflow that dropped
  // it would fail every caller passing the input.
  test('the live release workflow still declares the version_script input', () => {
    assert.deepEqual(liveProfile().optInWithKeys, ['version_script']);
  });

  test('the live trigger passes every caller rule under its own profile', () => {
    const root = mkdtempSync(join(tmpdir(), 'canonical-'));
    scratch.push(root);
    mkdirSync(join(root, '.github/workflows'), { recursive: true });
    cpSync(join(liveWorkflows, TRIGGER), join(root, '.github/workflows', TRIGGER));
    // A trigger that no longer calls the shared workflow would pass every rule vacuously.
    assert.deepEqual(
      scanRepo({ root }).files.map((file) => file.class),
      ['shared-caller']
    );
    const { findings } = runChecks({
      root,
      profile: liveProfile(),
      context: { defaultBranch: 'main', repository: '0xPolygon/pipelines', today: '2026-11-16' }
    });
    assert.deepEqual(
      findings.filter((finding) => finding.ruleId.startsWith('caller/')),
      []
    );
  });

  test('a release workflow whose publish job gains packages: write no longer matches the committed profile', () => {
    const liveRelease = readFileSync(join(liveWorkflows, RELEASE), 'utf8');
    const anchor = '    permissions:\n      id-token: write # npm OIDC trusted publishing\n';
    assert.equal(liveRelease.split(anchor).length, 2, 'the publish job permissions anchor moved');
    const dir = mkdtempSync(join(tmpdir(), 'canonical-mutated-'));
    scratch.push(dir);
    cpSync(join(liveWorkflows, TRIGGER), join(dir, TRIGGER));
    const mutated = liveRelease.replace(anchor, `${anchor}      packages: write\n`);
    writeFileSync(join(dir, RELEASE), mutated);
    const profile = profileFrom({ dir });
    assert.equal(profile.floor.packages, 'write');
    assert.notDeepEqual(profile, expectedLive);
  });
});
