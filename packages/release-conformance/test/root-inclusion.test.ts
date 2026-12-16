import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';

import type { Finding } from '../src/types.ts';

import { runChecks } from '../src/engine.ts';
import { liveProfile } from './helpers/live-profile.ts';

const scratch: string[] = [];
after(() => {
  for (const path of scratch) rmSync(path, { recursive: true, force: true });
});

const WF = '.github/workflows/r.yml';

const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'root-inclusion-'));
  scratch.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

const findingsOf = (files: Record<string, string>): Finding[] =>
  runChecks({
    root: tree(files),
    profile: liveProfile(),
    context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
  }).findings.filter((f) => f.file === WF);

const publishFound = (findings: Finding[]): boolean =>
  findings.some((f) => f.ruleId === 'publisher/environment' && f.severity === 'error');

const ENV_LINE = 'NPM_CONFIG_INCLUDE_WORKSPACE_ROOT: "true"';

type Kind = 'id' | 'token';

/** One job holding either credential; each placement of an extra `env` entry or earlier run line is a parameter. */
const workflow = ({
  kind,
  command,
  workflowEnv,
  jobEnv,
  stepEnv,
  before
}: {
  kind: Kind;
  command: string;
  workflowEnv?: string;
  jobEnv?: string;
  stepEnv?: string;
  before?: string;
}): string => {
  const credential =
    kind === 'id'
      ? '    permissions:\n      id-token: write\n'
      : '    permissions:\n      contents: read\n';
  const tokenEnv = kind === 'token' ? ['NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}'] : [];
  const jobEnvLines = [...tokenEnv, ...(jobEnv === undefined ? [] : [jobEnv])];
  return [
    'on:\n  push:\n    branches: [main]\n',
    workflowEnv === undefined ? '' : `env:\n  ${workflowEnv}\n`,
    'permissions: {}\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n',
    credential,
    jobEnvLines.length === 0 ? '' : `    env:\n${jobEnvLines.map((l) => `      ${l}\n`).join('')}`,
    '    steps:\n',
    before === undefined ? '' : `      - run: ${before}\n`,
    `      - run: ${command}\n`,
    stepEnv === undefined ? '' : `        env:\n          ${stepEnv}\n`
  ].join('');
};

const pkg = (scripts: Record<string, string>, name: string): string =>
  JSON.stringify({ name, scripts });

/** The workspace root's `release` publishes; the one package's does not, so `-r` without the root misses it. */
const layout = {
  'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
  'package.json': pkg({ release: 'npm publish' }, 'root'),
  'packages/a/package.json': pkg({ release: 'echo done' }, 'a')
};

const KINDS: Kind[] = ['id', 'token'];

void describe('-r is inexact wherever the workspace root may be added to it', () => {
  for (const kind of KINDS) {
    void it(`reads the root when the command names the setting (${kind} job)`, () => {
      for (const flag of ['--include-workspace-root', '--include-workspace-root=true']) {
        const findings = findingsOf({
          [WF]: workflow({ kind, command: `pnpm -r ${flag} run release` }),
          ...layout
        });
        assert.ok(publishFound(findings), flag);
      }
    });

    for (const scope of ['workflowEnv', 'jobEnv', 'stepEnv'] as const) {
      void it(`reads the root when ${scope} names the setting (${kind} job)`, () => {
        const findings = findingsOf({
          [WF]: workflow({ kind, command: 'pnpm -r run release', [scope]: ENV_LINE }),
          ...layout
        });
        assert.ok(publishFound(findings), scope);
      });
    }

    for (const before of [
      'pnpm config set include-workspace-root true',
      'echo "include-workspace-root=true" >> .npmrc'
    ]) {
      void it(`reads the root when an earlier run line does: ${before} (${kind} job)`, () => {
        const findings = findingsOf({
          [WF]: workflow({ kind, command: 'pnpm -r run release', before }),
          ...layout
        });
        assert.ok(publishFound(findings), before);
      });
    }
  }

  void it("reads the root when only a package script's command names the setting (id job)", () => {
    // Only a job holding `id-token: write` follows a script into the scripts it calls.
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm --filter a run ship' }),
      ...layout,
      'packages/a/package.json': pkg(
        { ship: 'pnpm -r --include-workspace-root run release', release: 'echo done' },
        'a'
      )
    });
    assert.ok(publishFound(findings));
  });

  void it('stays exact when nothing in reach names the setting', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm -r run release' }),
      ...layout
    });
    assert.ok(!publishFound(findings));
  });
});
