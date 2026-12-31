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
const POSSIBLE = 'publisher/possible-publish';

const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'cd-inner-'));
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

const fires = (findings: Finding[]): boolean =>
  findings.some((f) => f.ruleId === POSSIBLE && f.severity === 'error');

const publishFound = (findings: Finding[]): boolean =>
  findings.some((f) => f.ruleId === 'publisher/environment' && f.severity === 'error');

const couldNotResolve = (findings: Finding[]): string =>
  findings
    .map((f) => /could not resolve [^;.]*/.exec(f.message)?.[0])
    .find((m) => m !== undefined) ?? '';

const PUSH = 'on:\n  push:\n    branches: [main]\n';
const JOBS = {
  id: 'permissions: {}\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    permissions:\n      id-token: write\n',
  token:
    'permissions: {}\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n    env:\n      NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n'
};
type Kind = keyof typeof JOBS;
const KINDS: Kind[] = ['id', 'token'];

const workflow = ({ kind, steps }: { kind: Kind; steps: string }): string =>
  `${PUSH}${JOBS[kind]}    steps:\n${steps}`;

const run = (command: string, extra = ''): string =>
  `      - run: ${
    command.includes('\n')
      ? `|\n${command
          .split('\n')
          .map((l) => `          ${l}`)
          .join('\n')}`
      : command
  }\n${extra}`;

const pkg = (scripts: Record<string, string>, name?: string): string =>
  JSON.stringify({ ...(name === undefined ? {} : { name }), scripts });

/** `build` calls `prebundle`, which no package.json defines, at the root and in `packages/a`. */
const withInner = (call: string): Record<string, string> => ({
  'package.json': pkg({ build: call, lint: 'echo' }),
  'packages/a/package.json': pkg({ build: call }),
  'packages/b/package.json': pkg({ lint: 'echo' })
});

const REASON = /^could not resolve prebundle: a cd the check cannot follow exactly/;

void describe('D3: an optional inner script behind a cd the check cannot follow', () => {
  const forms: Record<string, string> = {
    'cd then cd -': 'cd packages/b\nnpm run lint\ncd -\nnpm run build',
    'a variable cd': 'cd "$DIR"\nnpm run build',
    'a home directory cd': 'cd ~/app\nnpm run build'
  };
  const calls: Record<string, string> = {
    'with --if-present': 'npm run prebundle --if-present && tsc',
    'without --if-present': 'npm run prebundle && tsc'
  };

  for (const kind of KINDS) {
    for (const [callName, call] of Object.entries(calls)) {
      for (const [name, command] of Object.entries(forms)) {
        void it(`is a notice naming the script and the reason: ${name}, ${callName} (${kind} job)`, () => {
          const findings = findingsOf({
            [WF]: workflow({ kind, steps: run(command) }),
            ...withInner(call)
          });
          assert.ok(!fires(findings), command);
          if (kind === 'id') assert.match(couldNotResolve(findings), REASON);
        });
      }
    }
  }

  void it('still reads a publish that the inner script defines in a directory it read', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', steps: run('cd "$DIR"\nnpm run build') }),
      'package.json': pkg({
        build: 'npm run prebundle --if-present && tsc',
        prebundle: 'npm publish'
      })
    });
    assert.ok(publishFound(findings));
  });

  for (const command of [
    'if [ -d packages/a ]; then cd packages/a; fi\nnpm run build',
    'while true; do cd packages/a; npm run build; done'
  ]) {
    void it(`keeps main's verdict for a cd in a condition or loop: ${command.split('\n')[0]}`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind: 'id', steps: run(command) }),
        ...withInner('npm run prebundle --if-present && tsc')
      });
      assert.ok(fires(findings));
    });
  }

  void it('keeps main for an expression working-directory', () => {
    const findings = findingsOf({
      [WF]: workflow({
        kind: 'id',
        steps: run('npm run build', '        working-directory: ${{ inputs.dir }}\n')
      }),
      ...withInner('npm run prebundle --if-present && tsc')
    });
    assert.ok(fires(findings));
  });

  void it('fires for an expression working-directory and a cd the check cannot follow', () => {
    const findings = findingsOf({
      [WF]: workflow({
        kind: 'id',
        steps: run('cd "$DIR"\nnpm run build', '        working-directory: ${{ inputs.dir }}\n')
      }),
      ...withInner('npm run prebundle --if-present && tsc')
    });
    assert.ok(fires(findings));
  });
});

void describe('a package selector or a directory flag behind a cd the check cannot follow', () => {
  // A command that selects packages, runs workspace-wide or names a directory cannot say where a script is
  // absent from, so the unfollowed cd is not the only limit and an absent inner script is not excused.
  const commands = [
    'pnpm -r run build',
    'pnpm --filter a run build',
    'npm run build --workspaces',
    'npm run build -w packages/a',
    'npm --prefix packages/a run build'
  ];
  for (const command of commands)
    for (const [callName, call] of Object.entries({
      'with --if-present': 'npm run prebundle --if-present && tsc',
      'without --if-present': 'npm run prebundle && tsc'
    }))
      void it(`fires: ${command}, ${callName}`, () => {
        const findings = findingsOf({
          [WF]: workflow({ kind: 'id', steps: run(`cd "$DIR"\n${command}`) }),
          ...withInner(call)
        });
        assert.ok(fires(findings), command);
      });
});
