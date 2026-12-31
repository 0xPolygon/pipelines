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
const ACTION = '.github/actions/x/action.yml';
const POSSIBLE = 'publisher/possible-publish';
const CHECKOUT = 'actions/checkout@0000000000000000000000000000000000000000';

const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'foreign-'));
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
    .map((f) => /could not resolve [^;.]*[^;]*/.exec(f.message)?.[0])
    .find((m) => m !== undefined) ?? '';

const PUSH = 'on:\n  push:\n    branches: [main]\n';
const JOBS = {
  id: 'permissions: {}\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    permissions:\n      id-token: write\n',
  token:
    'permissions: {}\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n    env:\n      NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n'
};
type Kind = keyof typeof JOBS;
const KINDS: Kind[] = ['id', 'token'];

/** This repository, and a second repository checked out beside it at `docs`. */
const TWO_CHECKOUTS = `      - uses: ${CHECKOUT}\n      - uses: ${CHECKOUT}\n        with:\n          repository: acme/docs\n          path: docs\n`;

const workflow = ({ kind, steps }: { kind: Kind; steps: string }): string =>
  `${PUSH}${JOBS[kind]}    steps:\n${steps}`;

const run = (command: string): string =>
  `      - run: ${
    command.includes('\n')
      ? `|\n${command
          .split('\n')
          .map((l) => `          ${l}`)
          .join('\n')}`
      : command
  }\n`;

const pkg = (scripts: Record<string, string>, name?: string): string =>
  JSON.stringify({ ...(name === undefined ? {} : { name }), scripts });

const root = { 'package.json': pkg({ test: 'echo' }) };

void describe('D1: a cd or a directory flag into another repository checkout is not looked up', () => {
  const forms: Record<string, string> = {
    'cd on its own line': 'cd docs\nnpm ci\nnpm run build',
    'cd and a command': 'cd docs && npm run build',
    'a subshell': '(cd docs && npm run build)',
    'a deeper directory': 'cd docs/sub && npm run build',
    'the workspace variable': 'cd "$GITHUB_WORKSPACE/docs" && npm run build',
    'the workspace expression': 'cd ${{ github.workspace }}/docs && npm run build',
    'npm --prefix': 'npm --prefix docs run build',
    'pnpm -C': 'pnpm -C docs run build',
    'pnpm --dir': 'pnpm --dir docs run build',
    'yarn --cwd': 'yarn --cwd docs run build'
  };
  for (const kind of KINDS) {
    for (const [name, command] of Object.entries(forms)) {
      void it(`is a notice for ${name} (${kind} job)`, () => {
        const findings = findingsOf({
          [WF]: workflow({ kind, steps: TWO_CHECKOUTS + run(command) }),
          ...root
        });
        assert.ok(!fires(findings), command);
        if (kind === 'id')
          assert.match(
            couldNotResolve(findings),
            /^could not resolve build: another repository's checkout/
          );
      });
    }

    void it(`is a notice for the same cd in a local composite step (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, steps: `${TWO_CHECKOUTS}      - uses: ./.github/actions/x\n` }),
        [ACTION]:
          'name: x\nruns:\n  using: composite\n  steps:\n    - shell: bash\n      run: cd docs && npm run build\n',
        ...root
      });
      assert.ok(!fires(findings));
    });

    void it(`keeps the notice for a working-directory there (${kind} job)`, () => {
      const steps = `${TWO_CHECKOUTS}      - run: npm run build\n        working-directory: docs\n`;
      assert.ok(!fires(findingsOf({ [WF]: workflow({ kind, steps }), ...root })));
    });

    void it(`still reads a publish defined in this repository (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, steps: TWO_CHECKOUTS + run('cd docs && npm run release') }),
        'package.json': pkg({ release: 'npm publish' })
      });
      assert.ok(publishFound(findings));
    });
  }

  void it('still fires for a cd into a directory of this repository', () => {
    const steps = TWO_CHECKOUTS + run('cd packages/a && npm run nope');
    assert.ok(
      fires(
        findingsOf({
          [WF]: workflow({ kind: 'id', steps }),
          ...root,
          'packages/a/package.json': pkg({ build: 'echo' })
        })
      )
    );
  });

  void it('is read as a package selector for a directory flag into this repository', () => {
    const steps = TWO_CHECKOUTS + run('npm --prefix packages/a run nope');
    assert.ok(
      !fires(
        findingsOf({
          [WF]: workflow({ kind: 'id', steps }),
          ...root,
          'packages/a/package.json': pkg({ build: 'echo' })
        })
      )
    );
  });

  void it('does not mistake a sibling name for the checkout path', () => {
    const steps = TWO_CHECKOUTS + run('cd docs-site && npm run nope');
    assert.ok(fires(findingsOf({ [WF]: workflow({ kind: 'id', steps }), ...root })));
  });

  void it('is a notice for a cd below a checkout path of another repository nested in this one', () => {
    const steps =
      `      - uses: ${CHECKOUT}\n        with:\n          path: repo\n` +
      `      - uses: ${CHECKOUT}\n        with:\n          repository: acme/docs\n          path: repo/docs\n` +
      '      - run: cd repo/docs && npm run build\n        working-directory: .\n';
    assert.ok(!fires(findingsOf({ [WF]: workflow({ kind: 'id', steps }), ...root })));
  });
});

void describe('D2: yarn workspace <name> <word> without run may be a binary', () => {
  const monorepo = {
    'package.json': JSON.stringify({
      private: true,
      workspaces: ['packages/*'],
      scripts: { test: 'echo' }
    }),
    'packages/web/package.json': pkg({ build: 'echo', release: 'npm publish' }, 'web'),
    'packages/infra/package.json': pkg({ test: 'echo' }, 'infra')
  };
  for (const kind of KINDS) {
    for (const command of [
      'yarn workspace infra cdk deploy',
      'yarn workspace web tsc --noEmit',
      'yarn workspace web nope'
    ]) {
      void it(`is not a possible publish: ${command} (${kind} job)`, () => {
        const findings = findingsOf({
          [WF]: workflow({ kind, steps: run(command) }),
          ...monorepo
        });
        assert.ok(!fires(findings), command);
      });
    }

    void it(`still reads a publish named by a defined script (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, steps: run('yarn workspace web release') }),
        ...monorepo
      });
      assert.ok(publishFound(findings));
    });

    void it(`still reads a publish command behind the workspace (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, steps: run('yarn workspace web npm publish') }),
        ...monorepo
      });
      assert.ok(publishFound(findings));
    });
  }

  void it('is read as a selector for an explicit run of an absent script', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', steps: run('yarn workspace web run nope') }),
      ...monorepo
    });
    assert.ok(!fires(findings));
  });

  void it('treats the same call as a binary like `yarn <word>` does', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', steps: run('yarn cdk deploy') }),
      ...monorepo
    });
    assert.ok(!fires(findings));
  });
});

void describe('a return to the workspace root clears an earlier cd the check could not follow', () => {
  void it('judges an absent script at the root absent again', () => {
    const findings = findingsOf({
      [WF]: workflow({
        kind: 'id',
        steps: run('cd "$DIR"\ncd "$GITHUB_WORKSPACE"\nnpm run nope')
      }),
      ...root
    });
    assert.ok(fires(findings));
  });

  void it('stays a notice without the return', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', steps: run('cd "$DIR"\nnpm run nope') }),
      ...root
    });
    assert.ok(!fires(findings));
  });
});
