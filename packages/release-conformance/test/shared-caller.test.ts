import { strict as assert } from 'node:assert';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import type { Finding, Profile, RuleContext } from '../src/types.ts';

import { scanRepo } from '../src/repo-scan.ts';
import { checkSharedCaller } from '../src/rules/shared-caller.ts';
import {
  liveProfile,
  liveWorkflows,
  skeletonDir,
  skeletonProfile
} from './helpers/live-profile.ts';

/** `node:test` registration returns a promise that runner bookkeeping owns; callers never await it. */
const suite = (name: string, body: () => void): void => {
  void describe(name, body);
};
const test = (name: string, body: () => void): void => {
  void it(name, body);
};

const fixtures = join(import.meta.dirname, 'fixtures');
const callerDir = join(fixtures, 'shared-caller');

const loadProfile = (shape: 'pr1' | 'pr2'): Profile =>
  shape === 'pr1' ? liveProfile() : skeletonProfile();
const pr1 = loadProfile('pr1');
const pr2 = loadProfile('pr2');

const context: RuleContext = {
  defaultBranch: 'main',
  repository: 'example-org/example',
  today: '2026-11-15'
};

const scratch: string[] = [];
after(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

const runRule = ({
  dir,
  name,
  profile,
  ctx = context,
  defaultBranch
}: {
  dir: string;
  name: string;
  profile: Profile;
  ctx?: RuleContext;
  defaultBranch?: string;
}): Finding[] => {
  const root = mkdtempSync(join(tmpdir(), 'caller-'));
  scratch.push(root);
  mkdirSync(join(root, '.github/workflows'), { recursive: true });
  cpSync(join(dir, name), join(root, '.github/workflows', name));
  const [file] = scanRepo({ root }).files;
  assert.ok(file, 'scan returned no file');
  assert.equal(file.class, 'shared-caller', `${name} must classify as a shared caller`);
  return checkSharedCaller({
    model: file.model,
    scan: file,
    profile,
    context: defaultBranch === undefined ? ctx : { ...ctx, defaultBranch }
  });
};

const ruleIds = (findings: Finding[]): string[] =>
  [...new Set(findings.map((f) => f.ruleId))].sort();

suite('passing callers', () => {
  const passes: { name: string; profile: Profile; defaultBranch?: string; label: string }[] = [
    { name: 'pass-canonical-shape.yml', profile: pr1, label: 'canonical shape against pr1' },
    { name: 'pass-canonical-shape.yml', profile: pr2, label: 'canonical shape against pr2' },
    {
      name: 'pass-master-branch.yml',
      profile: pr2,
      defaultBranch: 'master',
      label: 'default branch master'
    },
    { name: 'pass-no-dispatch.yml', profile: pr2, label: 'no workflow_dispatch' },
    { name: 'pass-paths-filter.yml', profile: pr2, label: 'narrower paths filter' },
    {
      name: 'pass-wrapper-extra-jobs.yml',
      profile: pr2,
      label: 'job-level permissions under an empty top level, extra read-only job'
    },
    { name: 'pass-actions-read.yml', profile: pr2, label: 'actions: read is allowed' },
    {
      name: 'pass-extra-steps-job.yml',
      profile: pr2,
      label: 'extra job without publishing permission'
    },
    {
      name: 'pass-canonical-shape.yml',
      profile: pr1,
      label: 'attestations: write against the pr1 profile'
    }
  ];
  for (const { name, profile, defaultBranch, label } of passes) {
    test(`${label} (${name})`, () => {
      const options = { dir: callerDir, name, profile };
      const findings = runRule(
        defaultBranch === undefined ? options : { ...options, defaultBranch }
      );
      assert.deepEqual(findings, []);
    });
  }

  for (const shape of ['pr1', 'pr2'] as const) {
    test(`the ${shape === 'pr1' ? 'live' : 'attestation skeleton'} trigger passes in the checker's own repository`, () => {
      const findings = runRule({
        dir: shape === 'pr1' ? liveWorkflows : skeletonDir,
        name: 'apps-npm-release-trigger.yml',
        profile: shape === 'pr1' ? pr1 : pr2,
        ctx: { ...context, repository: '0xPolygon/pipelines' }
      });
      assert.deepEqual(findings, []);
    });
  }

  // The attestation job is on main, so the live profile requires the scope too.
  test('a caller without the attestations scope fails the live profile on the floor only', () => {
    assert.deepEqual(
      ruleIds(
        runRule({ dir: callerDir, name: 'fail-floor-missing-attestations.yml', profile: pr1 })
      ),
      ['caller/permissions-floor']
    );
  });
});

suite('failing callers: each fixture fails exactly the intended rule', () => {
  const fails: { name: string; rule: string; profile?: Profile }[] = [
    { name: 'fail-events-extra-input.yml', rule: 'caller/events' },
    { name: 'fail-events-pull-request-target.yml', rule: 'caller/pull-request-target' },
    { name: 'fail-events-push-tags.yml', rule: 'caller/events' },
    { name: 'fail-events-push-other-branch.yml', rule: 'caller/events' },
    { name: 'fail-events-push-two-branches.yml', rule: 'caller/events' },
    { name: 'fail-callee-ref-v1.yml', rule: 'caller/callee' },
    { name: 'fail-callee-ref-sha.yml', rule: 'caller/callee' },
    { name: 'fail-callee-ref-release.yml', rule: 'caller/callee' },
    { name: 'fail-callee-archived.yml', rule: 'caller/callee' },
    { name: 'fail-callee-local.yml', rule: 'caller/callee' },
    { name: 'fail-ceiling-write-all.yml', rule: 'caller/permissions-ceiling' },
    { name: 'fail-ceiling-no-block.yml', rule: 'caller/permissions-ceiling' },
    { name: 'fail-ceiling-packages-write.yml', rule: 'caller/permissions-ceiling' },
    { name: 'fail-ceiling-actions-write.yml', rule: 'caller/permissions-ceiling' },
    { name: 'fail-floor-missing-attestations.yml', rule: 'caller/permissions-floor', profile: pr2 },
    { name: 'fail-floor-actions-read-missing.yml', rule: 'caller/permissions-floor', profile: pr2 },
    { name: 'fail-scope-second-job-inherits.yml', rule: 'caller/publish-permission-scope' },
    { name: 'fail-scope-second-job-token.yml', rule: 'caller/publish-permission-scope' },
    { name: 'fail-secrets-inherit.yml', rule: 'caller/secrets-inherit' },
    { name: 'fail-secrets-extra.yml', rule: 'caller/secrets' },
    { name: 'fail-inputs-extra.yml', rule: 'caller/inputs' }
  ];
  for (const { name, rule, profile } of fails) {
    test(`${name} fails ${rule}`, () => {
      const findings = runRule({ dir: callerDir, name, profile: profile ?? pr2 });
      assert.deepEqual(ruleIds(findings), [rule]);
      for (const finding of findings) {
        assert.equal(finding.severity, 'error');
        assert.equal(finding.file, `.github/workflows/${name}`);
        assert.ok(finding.line >= 1, 'findings carry a line number');
      }
    });
  }

  test('a push with tags reports the tags requirement', () => {
    const findings = runRule({ dir: callerDir, name: 'fail-events-push-tags.yml', profile: pr2 });
    assert.ok(findings.some((f) => f.message.includes('tags')));
  });

  test('the message names the offending key', () => {
    const findings = runRule({ dir: callerDir, name: 'fail-inputs-extra.yml', profile: pr2 });
    assert.ok(findings[0]?.message.includes('extra_key'));
  });
});

suite('shared caller: allowed opt-in inputs', () => {
  for (const name of [
    'pass-opt-in-version-script-true.yml',
    'pass-opt-in-version-script-false.yml',
    'pass-opt-in-version-script-expression.yml'
  ]) {
    test(`${name} passes when the release workflow declares the input`, () => {
      assert.deepEqual(runRule({ dir: callerDir, name, profile: pr1 }), []);
    });
  }

  test('a non-boolean, non-expression value fails caller/inputs', () => {
    const findings = runRule({
      dir: callerDir,
      name: 'fail-opt-in-version-script-string.yml',
      profile: pr1
    });
    assert.deepEqual(ruleIds(findings), ['caller/inputs']);
    assert.ok(findings[0]?.message.includes('version_script'));
  });

  for (const name of [
    'fail-opt-in-version-script-quoted-false.yml',
    'fail-opt-in-version-script-quoted-true.yml'
  ]) {
    test(`${name}: a quoted string is not a boolean`, () => {
      const findings = runRule({ dir: callerDir, name, profile: pr1 });
      assert.deepEqual(ruleIds(findings), ['caller/inputs']);
    });
  }

  /** The base fixture with its `version_script:` line replaced by the given YAML (one or more lines). */
  const runValue = (yaml: string): Finding[] => {
    const dir = mkdtempSync(join(tmpdir(), 'caller-value-'));
    scratch.push(dir);
    const base = readFileSync(join(callerDir, 'pass-opt-in-version-script-true.yml'), 'utf8');
    const text = base.replace('      version_script: true\n', `${yaml}\n`);
    assert.notEqual(text, base, 'the fixture line to replace moved');
    writeFileSync(join(dir, 'case.yml'), text);
    return runRule({ dir, name: 'case.yml', profile: pr1 });
  };

  const rejectedValues: [string, string][] = [
    ['!!str true', '      version_script: !!str true'],
    ['a trailing space inside quotes', '      version_script: "true "'],
    ['a block scalar', '      version_script: |\n        true']
  ];
  for (const [label, yaml] of rejectedValues) {
    test(`${label} is not a boolean`, () => {
      assert.deepEqual(ruleIds(runValue(yaml)), ['caller/inputs']);
    });
  }

  const rejectedExpressions = [
    '${{ a }} junk ${{ b }}',
    '${{ true }}${{ false }}',
    '${{}}',
    '${{ a }}}}'
  ];
  for (const expression of rejectedExpressions) {
    test(`the value ${expression} is not exactly one expression`, () => {
      assert.deepEqual(ruleIds(runValue(`      version_script: ${expression}`)), ['caller/inputs']);
    });
  }

  test('one expression passes', () => {
    assert.deepEqual(runValue('      version_script: ${{ inputs.x }}'), []);
  });

  test('an unknown key still fails and the message lists the opt-ins', () => {
    const findings = runRule({ dir: callerDir, name: 'fail-inputs-unknown-key.yml', profile: pr1 });
    assert.deepEqual(ruleIds(findings), ['caller/inputs']);
    assert.ok(findings[0]?.message.includes('foo'));
    assert.ok(findings[0]?.message.includes('Allowed opt-ins: version_script'));
    assert.ok(findings[0]?.message.includes('snapshot_tag'));
  });

  test('the opt-in fails when the release workflow does not declare the input', () => {
    // Both committed shapes declare the input, so derive one that does not.
    const undeclared: Profile = { ...pr1, optInWithKeys: [] };
    const findings = runRule({
      dir: callerDir,
      name: 'pass-opt-in-version-script-true.yml',
      profile: undeclared
    });
    assert.deepEqual(ruleIds(findings), ['caller/inputs']);
    assert.ok(findings[0]?.message.includes('version_script'));
  });
});
