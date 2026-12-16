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
  const root = mkdtempSync(join(tmpdir(), 'workspace-runner-'));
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

const PUSH = 'on:\n  push:\n    branches: [main]\n';
const JOBS = {
  id: 'permissions: {}\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    permissions:\n      id-token: write\n',
  token:
    'permissions: {}\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n    env:\n      NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n'
};
type Kind = keyof typeof JOBS;
const KINDS: Kind[] = ['id', 'token'];

const workflow = ({ kind, command }: { kind: Kind; command: string }): string =>
  `${PUSH}${JOBS[kind]}    steps:\n      - run: ${command}\n`;

const pkg = (scripts: Record<string, string>, name?: string): string =>
  JSON.stringify({ ...(name === undefined ? {} : { name }), scripts });

/** A workspace root with no `build` or `release`, and a package `web` that defines both (release publishes). */
const monorepo = {
  'package.json': JSON.stringify({
    private: true,
    workspaces: ['packages/*'],
    scripts: { test: 'echo' }
  }),
  'packages/web/package.json': pkg({ build: 'echo', release: 'npm publish' }, 'web'),
  'packages/lib/package.json': pkg({ test: 'echo' }, 'lib')
};

void describe('N3: workspace runners resolve against the packages they reach', () => {
  for (const kind of KINDS) {
    for (const command of [
      'yarn workspace web run build',
      'yarn workspace web build',
      'lerna run build',
      'pnpm exec lerna run build',
      'npm run build --workspace=web',
      'npm run build -w web',
      'npm run build -w packages/web',
      'npm run build --workspaces'
    ]) {
      void it(`passes a script defined in the package: ${command} (${kind} job)`, () => {
        const findings = findingsOf({ [WF]: workflow({ kind, command }), ...monorepo });
        assert.ok(!fires(findings), command);
      });
    }

    for (const command of [
      'yarn workspace web run release',
      'npm run release -w web',
      'lerna run release'
    ]) {
      void it(`reads the publish in the package: ${command} (${kind} job)`, () => {
        const findings = findingsOf({ [WF]: workflow({ kind, command }), ...monorepo });
        assert.ok(publishFound(findings), command);
      });
    }
  }

  for (const command of [
    'yarn workspace web run nope',
    'lerna run nope',
    'npm run nope -w web',
    'npm run nope --workspaces'
  ]) {
    void it(`fires when no package defines the script: ${command}`, () => {
      const findings = findingsOf({ [WF]: workflow({ kind: 'id', command }), ...monorepo });
      assert.ok(fires(findings), command);
    });
  }

  void it('resolves the named package, not every package', () => {
    // `lib` has no `build`; the named workspace is the one that runs, so its absence is real.
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'yarn workspace lib run build' }),
      ...monorepo
    });
    assert.ok(fires(findings));
  });

  void it('is a notice for a package named by a variable when a package defines the script', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'yarn workspace "$PKG" run build' }),
      ...monorepo
    });
    assert.ok(!fires(findings));
  });

  void it('is a possible publish for a package named by a variable when no package defines the script', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'yarn workspace "$PKG" run nope' }),
      ...monorepo
    });
    assert.ok(fires(findings));
  });
});

void describe('the package walk limit guards a plain workspace-wide run', () => {
  const many = (): Record<string, string> =>
    Object.fromEntries(
      Array.from({ length: 450 }, (_, index) => [`d${String(index).padStart(3, '0')}/keep.txt`, ''])
    );

  for (const command of ['npm run bundle --workspaces', 'lerna run bundle']) {
    void it(`is a notice when the walk stopped before every package was seen: ${command}`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind: 'id', command }),
        'package.json': pkg({ test: 'echo' }),
        ...many()
      });
      assert.ok(!fires(findings), command);
    });

    void it(`fires when the walk was complete and the script is absent: ${command}`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind: 'id', command }),
        'package.json': pkg({ test: 'echo' }),
        'a/package.json': pkg({ test: 'echo' })
      });
      assert.ok(fires(findings), command);
    });
  }
});
