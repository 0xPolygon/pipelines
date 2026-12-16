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
  const root = mkdtempSync(join(tmpdir(), 'workspace-selection-'));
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

const fires = (findings: Finding[]): boolean =>
  findings.some((f) => f.ruleId === 'publisher/possible-publish' && f.severity === 'error');

const ENV_LINE = 'NPM_CONFIG_INCLUDE_WORKSPACE_ROOT: "true"';

type Kind = 'id' | 'token';
const KINDS: Kind[] = ['id', 'token'];

/** One job holding either credential; each placement of an extra `env` entry or earlier run line is a parameter. */
const workflow = ({
  kind,
  command,
  workflowEnv,
  jobEnv,
  stepEnv,
  before,
  workingDirectory
}: {
  kind: Kind;
  command: string;
  workingDirectory?: string;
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
    workingDirectory === undefined ? '' : `        working-directory: ${workingDirectory}\n`,
    stepEnv === undefined ? '' : `        env:\n          ${stepEnv}\n`
  ].join('');
};

const pkg = (scripts: Record<string, string>, name: string): string =>
  JSON.stringify({ name, scripts });

/** An npm workspace whose root `release` publishes and whose one package, `a`, does not. */
const npmLayout = (): Record<string, string> => ({
  'package.json': JSON.stringify({
    name: 'root',
    workspaces: ['packages/*'],
    scripts: { release: 'npm publish' }
  }),
  'packages/a/package.json': pkg({ release: 'echo done' }, 'a')
});

/** A pnpm workspace whose root `release` publishes and whose one package, `a`, does not. */
const pnpmLayout = (): Record<string, string> => ({
  'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
  'package.json': pkg({ release: 'npm publish' }, 'root'),
  'packages/a/package.json': pkg({ release: 'echo done' }, 'a')
});

void describe('npm -w keeps the reading of every package, so a root that npm also runs is read', () => {
  for (const kind of KINDS) {
    for (const command of [
      'npm run release -w a --include-workspace-root',
      'npm run release --workspace=a --include-workspace-root=true',
      'npm -w a --include-workspace-root run release',
      'npm run release -w a -iwr',
      'npm run release --if-present -w a --include-workspace-root'
    ]) {
      void it(`finds the root publish for ${command} (${kind} job)`, () => {
        assert.ok(publishFound(findingsOf({ [WF]: workflow({ kind, command }), ...npmLayout() })));
      });
    }

    void it(`finds the root publish when .npmrc names the setting (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, command: 'npm run release -w a' }),
        ...npmLayout(),
        '.npmrc': 'include-workspace-root=true\n'
      });
      assert.ok(publishFound(findings));
    });

    for (const scope of ['workflowEnv', 'jobEnv', 'stepEnv'] as const) {
      void it(`finds the root publish when ${scope} names the setting (${kind} job)`, () => {
        const findings = findingsOf({
          [WF]: workflow({ kind, command: 'npm run release -w a', [scope]: ENV_LINE }),
          ...npmLayout()
        });
        assert.ok(publishFound(findings), scope);
      });
    }

    void it(`finds the root publish after an earlier npm config set (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({
          kind,
          command: 'npm run release -w a',
          before: 'npm config set include-workspace-root true'
        }),
        ...npmLayout()
      });
      assert.ok(publishFound(findings));
    });
  }
});

void describe('pnpm --filter keeps the reading of every package and the root', () => {
  for (const kind of KINDS) {
    for (const command of [
      'pnpm --filter a run release',
      'pnpm -F a run release',
      'pnpm --filter=a run release',
      'pnpm --filter ./packages/a run release',
      'pnpm --filter a release',
      'pnpm run release --filter a',
      'pnpm release -F a'
    ]) {
      void it(`finds a root script that publishes for ${command} (${kind} job)`, () => {
        assert.ok(publishFound(findingsOf({ [WF]: workflow({ kind, command }), ...pnpmLayout() })));
      });
    }

    void it(`finds a publish in the selected package (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, command: 'pnpm --filter a run release' }),
        ...pnpmLayout(),
        'package.json': pkg({ test: 'echo' }, 'root'),
        'packages/a/package.json': pkg({ release: 'npm publish' }, 'a')
      });
      assert.ok(publishFound(findings));
    });

    void it(`finds a publish in a package the filter does not name (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, command: 'pnpm --filter a run release' }),
        ...pnpmLayout(),
        'package.json': pkg({ test: 'echo' }, 'root'),
        'packages/b/package.json': pkg({ release: 'npm publish' }, 'b')
      });
      assert.ok(publishFound(findings));
    });

    // A filter written after the script name is read as a filter wherever the command runs.
    void it(`finds the publish of the directory the command runs in (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({
          kind,
          command: 'pnpm run release --filter a',
          workingDirectory: 'packages/b'
        }),
        ...pnpmLayout(),
        'package.json': pkg({ test: 'echo' }, 'root'),
        'packages/b/package.json': pkg({ release: 'npm publish' }, 'b')
      });
      assert.ok(publishFound(findings));
    });
  }

  void it('passes when a package defines the script', () => {
    for (const command of ['pnpm --filter a build', 'pnpm --filter a run build']) {
      const findings = findingsOf({
        [WF]: workflow({ kind: 'id', command }),
        'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
        'package.json': pkg({ test: 'echo' }, 'root'),
        'packages/a/package.json': pkg({ build: 'tsc -b' }, 'a'),
        'packages/b/package.json': pkg({ test: 'echo' }, 'b')
      });
      assert.ok(!fires(findings), command);
      assert.ok(!publishFound(findings), command);
    }
  });

  void it('reads a sibling package whose own script calls something undefined', () => {
    // `legacy` has a `build` that calls a script no package defines. The filter is not resolved, so
    // every package that defines `build` is read, as for `-r`.
    for (const command of ['pnpm --filter web build', 'pnpm --filter web run build']) {
      const findings = findingsOf({
        [WF]: workflow({ kind: 'id', command }),
        'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
        'package.json': pkg({ test: 'echo' }, 'root'),
        'packages/web/package.json': pkg({ build: 'tsc -b' }, 'web'),
        'packages/legacy/package.json': pkg({ build: 'pnpm run generate-everything' }, 'legacy')
      });
      assert.ok(fires(findings), command);
    }
  });

  void it('keeps the notice when no package defines the script', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm --filter a run nope' }),
      ...pnpmLayout()
    });
    assert.ok(!fires(findings));
  });
});

void describe('a script reached through a package script keeps the reading of every package', () => {
  // `a` runs `release`, whose body reaches a `pub` that only the root or another package publishes.
  const layout = (inner: string): Record<string, string> => ({
    'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
    'package.json': pkg({ pub: 'npm publish' }, 'root'),
    'packages/a/package.json': pkg({ release: inner, pub: 'echo ok' }, 'a'),
    'packages/b/package.json': pkg({ pub: 'npm publish' }, 'b')
  });

  for (const outer of [
    'pnpm --filter a run release',
    'pnpm -F a run release',
    'pnpm --filter ./packages/a run release'
  ]) {
    for (const inner of [
      'pnpm -w run pub',
      'pnpm --workspace-root run pub',
      'pnpm -w pub',
      'pnpm --parallel run pub',
      'pnpm -rw run pub',
      'pnpm -C ../b run pub',
      'pnpm --dir ../.. run pub',
      'npm --prefix ../b run pub',
      'npm run pub --prefix ../..',
      'yarn --cwd ../b run pub',
      'npm run pub --ws',
      'lerna run pub'
    ]) {
      void it(`finds the publish behind ${inner} reached by ${outer}`, () => {
        const findings = findingsOf({
          [WF]: workflow({ kind: 'id', command: outer }),
          ...layout(inner)
        });
        assert.ok(publishFound(findings), inner);
      });
    }
  }
});

void describe('yarn workspace <name> keeps the reading of every package and the root', () => {
  void it('reads a sibling package', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'yarn workspace a release' }),
      ...npmLayout(),
      'packages/b/package.json': pkg({ release: 'npm publish' }, 'b')
    });
    assert.ok(publishFound(findings));
  });

  void it('finds a publish in the named package', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'yarn workspace a release' }),
      ...npmLayout(),
      'packages/a/package.json': pkg({ release: 'npm publish' }, 'a')
    });
    assert.ok(publishFound(findings));
  });

  void it('keeps the notice when no package defines the script', () => {
    for (const command of ['yarn workspace a nope', 'yarn workspace a run nope']) {
      assert.ok(
        !fires(findingsOf({ [WF]: workflow({ kind: 'id', command }), ...npmLayout() })),
        command
      );
    }
  });
});

void describe('every other selector keeps the reading of every package and the root', () => {
  const layout = (): Record<string, string> => ({
    'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
    'package.json': pkg({ test: 'echo' }, 'root'),
    'packages/core/package.json': pkg({ test: 'echo', build: 'tsc -b' }, '@acme/core'),
    'packages/web/package.json': pkg({ test: 'echo' }, 'web')
  });

  void it('does not fire for pnpm --parallel run when only packages define the script', () => {
    // `--parallel` runs the script in every package; the root is not where it is looked up.
    for (const command of ['pnpm --parallel run build', 'pnpm --parallel build']) {
      assert.ok(
        !fires(findingsOf({ [WF]: workflow({ kind: 'id', command }), ...layout() })),
        command
      );
    }
  });

  for (const command of [
    'pnpm --filter "@acme/*" --if-present run lint',
    'pnpm --filter "./packages/*" --if-present run lint',
    'pnpm --filter core --if-present run lint',
    'pnpm --filter "...web" --if-present run lint',
    'npm run lint --if-present -w core',
    'npm run lint --if-present --workspaces',
    'pnpm -r --if-present run lint'
  ]) {
    void it(`keeps the notice for ${command} when no package defines the script`, () => {
      assert.ok(!fires(findingsOf({ [WF]: workflow({ kind: 'id', command }), ...layout() })));
    });
  }

  for (const command of [
    'pnpm -r run nope',
    'pnpm --recursive run nope',
    'pnpm --filter "@acme/*" run nope',
    'pnpm --filter core run nope',
    'pnpm -w run nope',
    'pnpm --workspace-root run nope',
    'pnpm --parallel run nope',
    'pnpm -C packages/core run nope',
    'pnpm --dir packages/core run nope',
    'npm --prefix packages/core run nope',
    'npm run nope --ws',
    'npm run nope -iwr',
    'pnpm -Fcore run nope',
    'pnpm -rw run nope',
    'pnpm --filter-prod core run nope',
    'npm run nope -w core',
    'npm run nope --workspaces',
    'yarn workspaces foreach -A run nope',
    'lerna run nope'
  ]) {
    void it(`keeps the notice for ${command} when no package defines the script`, () => {
      assert.ok(!fires(findingsOf({ [WF]: workflow({ kind: 'id', command }), ...layout() })));
    });
  }

  for (const command of [
    'pnpm -r run release',
    'pnpm --filter "*" run release',
    'pnpm --filter "!web" run release',
    'pnpm --filter "...web" run release',
    'npm run release -ws',
    'npm run release -w packages'
  ]) {
    void it(`finds a publish in any package for ${command}`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind: 'id', command }),
        ...layout(),
        'packages/web/package.json': pkg({ release: 'npm publish' }, 'web')
      });
      assert.ok(publishFound(findings), command);
    });
  }

  void it('reads the root and every package for -r', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm -r run release' }),
      ...layout(),
      'package.json': pkg({ release: 'npm publish' }, 'root')
    });
    assert.ok(publishFound(findings));
  });

  void it('still fires for a plain run whose script is absent', () => {
    assert.ok(
      fires(findingsOf({ [WF]: workflow({ kind: 'id', command: 'pnpm run nope' }), ...layout() }))
    );
  });
});
