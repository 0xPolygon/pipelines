import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';

import type { CheckResult } from '../src/types.ts';

import { runChecks } from '../src/engine.ts';
import { liveProfile } from './helpers/live-profile.ts';

const scratch: string[] = [];
after(() => {
  for (const path of scratch) rmSync(path, { recursive: true, force: true });
});

const WF = '.github/workflows/r.yml';
const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'wrapper-scripts-'));
  scratch.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};
const ids = (result: CheckResult, severity: 'error' | 'notice'): string[] =>
  [...new Set(result.findings.filter((f) => f.severity === severity).map((f) => f.ruleId))].sort();

const HEAD =
  'on:\n  push:\n    branches: [main]\npermissions: {}\njobs:\n  publish:\n    runs-on: ubuntu-latest\n    environment: npm\n';
const OIDC = `${HEAD}    permissions:\n      id-token: write\n    steps:\n`;
const TOKEN = `${HEAD}    permissions:\n      contents: read\n    steps:\n`;

const run = ({
  kind,
  command,
  scripts
}: {
  kind: 'oidc' | 'token';
  command: string;
  scripts: Record<string, string>;
}): CheckResult => {
  const step =
    kind === 'oidc'
      ? `      - run: ${command}\n`
      : `      - run: ${command}\n        env:\n          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}\n`;
  return runChecks({
    root: tree({
      [WF]: `${kind === 'oidc' ? OIDC : TOKEN}${step}`,
      'package.json': JSON.stringify({ scripts })
    }),
    profile: liveProfile(),
    context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
  });
};

const OIDC_FIRES = ['publisher/id-token-with-code'];

void describe('a wrapper script that calls the script holding the publish', () => {
  void describe('in a job holding id-token: write', () => {
    const cases: Array<[string, Record<string, string>]> = [
      [
        'an inner script that installs and publishes',
        { release: 'npm run inner', inner: 'npm ci --ignore-scripts && changeset publish' }
      ],
      [
        'an inner script that builds and publishes',
        { release: 'npm run inner', inner: 'npm run build && changeset publish', build: 'tsc' }
      ],
      [
        'two levels of wrapper',
        {
          release: 'npm run outer',
          outer: 'npm run inner',
          inner: 'npm ci --ignore-scripts && changeset publish'
        }
      ]
    ];
    for (const [name, scripts] of cases)
      void it(`fires on ${name}`, () => {
        const result = run({ kind: 'oidc', command: 'npm run release', scripts });
        assert.deepEqual(ids(result, 'error'), OIDC_FIRES);
      });

    void it('fires, as a possible publish, when the inner script is not defined', () => {
      const result = run({
        kind: 'oidc',
        command: 'npm run release',
        scripts: { release: 'npm run inner' }
      });
      assert.deepEqual(ids(result, 'error'), ['publisher/possible-publish']);
    });

    void it('passes when the inner script is only the publish', () => {
      const passing: Array<Record<string, string>> = [
        { release: 'npm run inner', inner: 'changeset publish' },
        { release: 'npm run outer', outer: 'npm run inner', inner: 'changeset publish' }
      ];
      for (const scripts of passing)
        assert.deepEqual(
          ids(run({ kind: 'oidc', command: 'npm run release', scripts }), 'error'),
          []
        );
    });

    void it('fires on a wrapper that calls itself and holds a publish elsewhere', () => {
      const result = run({
        kind: 'oidc',
        command: 'npm run release',
        scripts: { release: 'npm run inner', inner: 'npm run release && changeset publish' }
      });
      assert.deepEqual(ids(result, 'error'), OIDC_FIRES);
    });
  });

  void describe('in a job holding an npm token', () => {
    // A token job keeps its one-level reading: a wrapper is not read through, whatever the inner script holds.
    void it('keeps the verdict it had for a wrapper, whatever the inner script holds', () => {
      for (const inner of [
        'npm ci && changeset publish',
        'npm ci --ignore-scripts && changeset publish',
        'changeset publish',
        undefined
      ]) {
        const scripts: Record<string, string> =
          inner === undefined ? { release: 'npm run inner' } : { release: 'npm run inner', inner };
        assert.deepEqual(
          ids(run({ kind: 'token', command: 'npm run release', scripts }), 'error'),
          ['publisher/npm-token-unconfined'],
          String(inner)
        );
      }
    });
  });
});
