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
const NOTICE = 'publisher/unclassified-id-token';

const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'partial-selectors-'));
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

const noticeText = (findings: Finding[]): string =>
  findings.find((f) => f.ruleId === NOTICE && f.severity === 'notice')?.message ?? '';

const PUSH = 'on:\n  push:\n    branches: [main]\n';
const JOBS = {
  id: 'permissions: {}\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    permissions:\n      id-token: write\n',
  token:
    'permissions: {}\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n    env:\n      NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n'
};
type Kind = keyof typeof JOBS;

const workflow = ({
  kind,
  command,
  directory
}: {
  kind: Kind;
  command: string;
  directory?: string;
}): string =>
  `${PUSH}${JOBS[kind]}    steps:\n      - ${directory === undefined ? '' : `working-directory: ${directory}\n        `}run: ${command}\n`;

const pkg = (scripts: Record<string, string>, name?: string): string =>
  JSON.stringify({ ...(name === undefined ? {} : { name }), scripts });

const KINDS: Kind[] = ['id', 'token'];

void describe('a selection that only partly resolves reads every package and the root', () => {
  /** `@acme/core` publishes; `other` does not. The selector `core` is not an exact name. */
  const scoped = {
    'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
    'package.json': pkg({ test: 'echo' }, 'root'),
    'packages/core/package.json': pkg({ release: 'npm publish' }, '@acme/core'),
    'packages/other/package.json': pkg({ release: 'echo done' }, 'other')
  };

  for (const kind of KINDS) {
    void it(`reads a publish behind a name that is not an exact package name (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, command: 'pnpm --filter core --filter other run release' }),
        ...scoped
      });
      assert.ok(publishFound(findings));
    });

    void it(`reads a publish behind a brace glob in the workspace file (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, command: 'pnpm -r run release' }),
        'pnpm-workspace.yaml': "packages:\n  - 'tools/*'\n  - '{packages,apps}/*'\n",
        'package.json': pkg({ test: 'echo' }, 'root'),
        'tools/t/package.json': pkg({ release: 'echo done' }, 't'),
        'apps/x/package.json': pkg({ release: 'npm publish' }, 'x')
      });
      assert.ok(publishFound(findings));
    });

    void it(`reads the root publish when the workspace root is configured into -r (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, command: 'pnpm -r run release' }),
        'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
        '.npmrc': 'include-workspace-root=true\n',
        'package.json': pkg({ release: 'npm publish' }, 'root'),
        'packages/a/package.json': pkg({ release: 'echo done' }, 'a')
      });
      assert.ok(publishFound(findings));
    });

    void it(`resolves --filter ./path from the step's directory (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, command: 'pnpm --filter ./a run release', directory: 'packages' }),
        'pnpm-workspace.yaml': "packages:\n  - 'a'\n  - 'packages/*'\n",
        'package.json': pkg({ test: 'echo' }, 'root'),
        'a/package.json': pkg({ release: 'echo done' }, 'top-a'),
        'packages/a/package.json': pkg({ release: 'npm publish' }, 'nested-a')
      });
      assert.ok(publishFound(findings));
    });

    void it(`reads everything under a directory named by npm -w (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, command: 'npm run release -w packages' }),
        'package.json': JSON.stringify({
          private: true,
          workspaces: ['packages', 'packages/*'],
          scripts: { test: 'echo' }
        }),
        'packages/package.json': pkg({ release: 'echo done' }, 'group'),
        'packages/a/package.json': pkg({ release: 'npm publish' }, 'a')
      });
      assert.ok(publishFound(findings));
    });
  }

  for (const command of [
    'pnpm --filter-prod core run release',
    'pnpm -w run release',
    'pnpm --workspace-root run release'
  ]) {
    void it(`reads every package behind a selector form the check does not model: ${command}`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind: 'id', command, directory: 'packages/other' }),
        ...scoped
      });
      assert.ok(publishFound(findings), command);
    });
  }

  void it('reads a publish behind a selection that is only a name pattern', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm --filter "co*" --filter other run release' }),
      ...scoped
    });
    assert.ok(publishFound(findings));
  });
});

void describe('a cd inside a package script resolves from that package', () => {
  const files = {
    'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
    'package.json': pkg({ test: 'echo' }, 'root'),
    'packages/a/package.json': pkg({ release: 'cd ../b && pnpm run publish-it' }, 'a'),
    'packages/b/package.json': pkg({ 'publish-it': 'npm publish' }, 'b')
  };

  void it('reads the publish the cd reaches (filter, id-token job)', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm --filter a run release' }),
      ...files
    });
    assert.ok(publishFound(findings));
  });

  void it('reads the publish the cd reaches (directory flag, id-token job)', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm -C packages/a run release' }),
      ...files
    });
    assert.ok(publishFound(findings));
  });

  void it('reads the wrapper as only the publish when the cd reaches the publishing script', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm --filter a run release' }),
      ...files
    });
    assert.ok(!findings.some((f) => f.ruleId === 'publisher/id-token-with-code'));
  });

  void it('keeps a cd the check cannot follow as a notice', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm --filter a run release' }),
      ...files,
      'packages/a/package.json': pkg({ release: 'cd "$TARGET" && pnpm run nowhere-defined' }, 'a')
    });
    assert.ok(!fires(findings));
  });
});

void describe('--if-present makes a script optional only on an exact lookup', () => {
  const files = {
    'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
    'package.json': pkg({ test: 'echo' }, 'root'),
    'packages/web/package.json': pkg({ bundle: 'echo done' }, 'web')
  };

  void it('does not read an argument after -- as --if-present', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'npm run nowhere -- --if-present' }),
      ...files
    });
    assert.ok(fires(findings));
  });

  void it('does not read a filter after -- as a selection', () => {
    // The root defines `bundle`; `--filter api-pkg` after `--` goes to the script, so the root's is the one that runs.
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm run bundle -- --filter api-pkg' }),
      ...files,
      'package.json': pkg({ bundle: 'echo done' }, 'root'),
      'packages/api/package.json': pkg({ test: 'echo' }, 'api-pkg')
    });
    assert.ok(!fires(findings));
  });

  void it('keeps --if-present optional when the lookup is exact', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'npm run nowhere --if-present' }),
      ...files
    });
    assert.ok(!fires(findings));
  });

  void it('does not make a script optional behind a selector that is not resolved exactly', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm --filter "web*" --if-present run nowhere' }),
      ...files
    });
    assert.ok(fires(findings));
  });
});

void describe('a selection that is not resolved exactly is never a silent pass', () => {
  const files = {
    'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
    'package.json': pkg({ test: 'echo' }, 'root'),
    'packages/web/package.json': pkg({ bundle: 'echo done' }, '@acme/web'),
    'packages/api/package.json': pkg({ test: 'echo' }, '@acme/api')
  };

  void it('is a notice naming the selector when the script exists and nothing publishes', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm --filter web run bundle' }),
      ...files
    });
    assert.ok(!fires(findings));
    assert.ok(
      noticeText(findings).includes(
        'could not resolve bundle: --filter web is not resolved exactly'
      ),
      noticeText(findings)
    );
  });

  void it('is a possible publish when the script is absent from every package and the root', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm --filter web run nowhere' }),
      ...files
    });
    assert.ok(fires(findings));
  });

  void it('is a possible publish behind a selector built from an expression', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm --filter "${{ inputs.package }}" run nowhere' }),
      ...files
    });
    assert.ok(fires(findings));
  });

  void it('is silent for an exact package name that defines the script', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm --filter @acme/web run bundle' }),
      ...files
    });
    assert.ok(!fires(findings));
    assert.ok(!noticeText(findings).includes('is not resolved exactly'));
  });

  void it('is silent for -r when the workspace root cannot be included', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm -r run bundle' }),
      ...files
    });
    assert.ok(!fires(findings));
    assert.ok(!noticeText(findings).includes('is not resolved exactly'));
  });
});
