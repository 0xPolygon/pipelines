import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';

import { runChecks } from '../src/engine.ts';
import { liveProfile } from './helpers/live-profile.ts';

// A package manager's own subcommand can wrap the command that publishes (`yarn workspace <name> publish`,
// `pnpm recursive exec publish`): the publish after it is read as a publish, so the job is a publishing job.

const scratch: string[] = [];
after(() => {
  for (const path of scratch) rmSync(path, { recursive: true, force: true });
});

const WF = '.github/workflows/r.yml';
const HEAD =
  'on:\n  push:\n    branches: [main]\npermissions: {}\njobs:\n  publish:\n    runs-on: ubuntu-latest\n';
const TOKEN_ENV = '        env:\n          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n';

/** A publishing job with no `environment`, so the publish is recognised only when a finding names the missing one. */
const errors = ({ kind, command }: { kind: 'oidc' | 'token'; command: string }): string[] => {
  const permissions = kind === 'oidc' ? '      id-token: write\n' : '      contents: read\n';
  const root = mkdtempSync(join(tmpdir(), 'wrapped-publish-'));
  scratch.push(root);
  const files = {
    [WF]: `${HEAD}    permissions:\n${permissions}    steps:\n      - run: ${command}\n${kind === 'token' ? TOKEN_ENV : ''}`,
    'package.json': JSON.stringify({ scripts: { test: 'echo' } }),
    'web/package.json': JSON.stringify({ name: 'web', scripts: { release: 'npm publish' } })
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return [
    ...new Set(
      runChecks({
        root,
        profile: liveProfile(),
        context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
      })
        .findings.filter((f) => f.severity === 'error')
        .map((f) => f.ruleId)
    )
  ].sort();
};

void describe('a publish behind a wrapping subcommand is a publish', () => {
  for (const kind of ['oidc', 'token'] as const)
    for (const command of [
      'yarn workspace web publish',
      'yarn workspace web run publish',
      'pnpm recursive exec publish',
      'pnpm recursive publish',
      'pnpm multi publish',
      'yarn workspaces foreach publish',
      'yarn workspaces foreach npm publish',
      'yarn npm publish',
      'npm stage publish'
    ])
      void it(`${command} (${kind} job)`, () => {
        assert.deepEqual(errors({ kind, command }), ['publisher/environment']);
      });
});
