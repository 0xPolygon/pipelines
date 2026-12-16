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

void describe('a selector that is not an exact --filter reads every package and the root', () => {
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

    void it(`reads the root publish for -r (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, command: 'pnpm -r run release' }),
        'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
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
    // A root script calls it: an absent script behind `--filter "web*"` may still be a publish somewhere.
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm run ship' }),
      ...files,
      'package.json': pkg({ ship: 'pnpm --filter "web*" --if-present run nowhere' }, 'root')
    });
    assert.ok(fires(findings));
  });

  void it('makes a script optional behind an exact --filter', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm run ship' }),
      ...files,
      'package.json': pkg({ ship: 'pnpm --filter web --if-present run nowhere' }, 'root'),
      'packages/web/package.json': pkg({ bundle: 'echo done' }, 'web')
    });
    assert.ok(!fires(findings));
  });
});

void describe('an exact --filter that finds the script is silent', () => {
  const files = {
    'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
    'package.json': pkg({ test: 'echo' }, 'root'),
    'packages/web/package.json': pkg({ bundle: 'echo done' }, '@acme/web'),
    'packages/api/package.json': pkg({ test: 'echo' }, '@acme/api')
  };

  void it('does not fire for an exact package name that defines the script', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', command: 'pnpm --filter @acme/web run bundle' }),
      ...files
    });
    assert.ok(!fires(findings));
    assert.ok(!noticeText(findings).includes('could not resolve'));
  });
});
