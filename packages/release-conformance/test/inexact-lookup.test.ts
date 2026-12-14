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
const RULE = 'publisher/possible-publish';
const CHECKOUT = 'actions/checkout@0000000000000000000000000000000000000000';

const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'inexact-'));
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
  findings.some((f) => f.ruleId === RULE && f.severity === 'error');

/** The notice text of the one finding that names what the check could not resolve, or ''. */
const couldNotResolve = (findings: Finding[]): string =>
  findings
    .map((f) => /could not resolve [^;.]*/.exec(f.message)?.[0])
    .find((m) => m !== undefined) ?? '';

const PUSH = 'on:\n  push:\n    branches: [main]\n';
const JOB =
  'permissions: {}\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    permissions:\n      id-token: write\n';

/** A workflow whose one OIDC job runs `steps` (already indented as step entries). */
const workflow = ({ on = PUSH, steps }: { on?: string; steps: string }): string =>
  `${on}${JOB}    steps:\n${steps}`;

const run = (command: string, extra = ''): string =>
  `      - ${extra}run: ${
    command.includes('\n')
      ? `|\n${command
          .split('\n')
          .map((l) => `          ${l}`)
          .join('\n')}`
      : command
  }\n`;

const pkg = (scripts: Record<string, string>, name?: string): string =>
  JSON.stringify({ ...(name === undefined ? {} : { name }), scripts });

void describe('B1: --if-present allows an absent script', () => {
  for (const command of [
    'npm run bundle --if-present',
    'npm run --if-present bundle',
    'pnpm run --if-present bundle',
    'pnpm -r --if-present run bundle',
    'yarn run bundle --if-present'
  ]) {
    void it(`does not fire for ${command}`, () => {
      const findings = findingsOf({
        [WF]: workflow({ steps: run(command) }),
        'package.json': pkg({ test: 'echo' })
      });
      assert.ok(!fires(findings), command);
    });
  }

  void it('still fires without the flag', () => {
    const findings = findingsOf({
      [WF]: workflow({ steps: run('npm run bundle') }),
      'package.json': pkg({ test: 'echo' })
    });
    assert.ok(fires(findings));
  });
});

void describe('B2: a bare pnpm or yarn word may be a package binary', () => {
  for (const command of [
    'pnpm tsc --noEmit',
    'pnpm cdk deploy',
    'pnpm turbo run build',
    'pnpm changeset version',
    'pnpm bundle',
    'yarn tsc',
    'yarn bundle',
    'yarn workspaces foreach -A run build'
  ]) {
    void it(`does not fire possible-publish for ${command}`, () => {
      const findings = findingsOf({
        [WF]: workflow({ steps: run(command) }),
        'package.json': pkg({ test: 'echo' })
      });
      assert.ok(!fires(findings), command);
    });
  }

  for (const command of ['pnpm changeset publish', 'pnpm npm publish']) {
    void it(`still recognises ${command} as a publish`, () => {
      const findings = findingsOf({
        [WF]: workflow({ steps: run(command) }),
        'package.json': pkg({ test: 'echo' })
      });
      assert.ok(!fires(findings));
      assert.ok(
        findings.some((f) => f.ruleId === 'publisher/environment'),
        command
      );
    });
  }

  for (const command of ['pnpm run bundle', 'yarn run bundle', 'npm run bundle']) {
    void it(`fires for the explicit form ${command} with the script absent`, () => {
      const findings = findingsOf({
        [WF]: workflow({ steps: run(command) }),
        'package.json': pkg({ test: 'echo' })
      });
      assert.ok(fires(findings), command);
    });
  }
});

void describe('B3: where a cd leads', () => {
  const apps = (scripts: Record<string, string>): Record<string, string> => ({
    'package.json': pkg({ other: 'echo' }),
    'apps/web/package.json': pkg(scripts)
  });

  void it('joins a working-directory and a relative cd', () => {
    const steps = run('cd web && npm run bundle', 'working-directory: apps\n        ');
    assert.ok(!fires(findingsOf({ [WF]: workflow({ steps }), ...apps({ bundle: 'echo' }) })));
    assert.ok(fires(findingsOf({ [WF]: workflow({ steps }), ...apps({ test: 'echo' }) })));
  });

  void it('joins two cd lines', () => {
    const steps = run('cd apps\ncd web\nnpm run bundle');
    assert.ok(!fires(findingsOf({ [WF]: workflow({ steps }), ...apps({ bundle: 'echo' }) })));
    assert.ok(fires(findingsOf({ [WF]: workflow({ steps }), ...apps({ test: 'echo' }) })));
  });

  void it('ends a subshell cd at the closing parenthesis', () => {
    const steps = run('(cd apps/web && npm run bundle)\nnpm run other');
    assert.ok(!fires(findingsOf({ [WF]: workflow({ steps }), ...apps({ bundle: 'echo' }) })));
    assert.ok(fires(findingsOf({ [WF]: workflow({ steps }), ...apps({ test: 'echo' }) })));
  });

  void it('follows pushd and popd', () => {
    const steps = run('pushd apps/web\nnpm run bundle\npopd\nnpm run other');
    assert.ok(!fires(findingsOf({ [WF]: workflow({ steps }), ...apps({ bundle: 'echo' }) })));
    assert.ok(fires(findingsOf({ [WF]: workflow({ steps }), ...apps({ test: 'echo' }) })));
  });

  for (const [label, command] of [
    ['a variable', 'cd "$APP_DIR" && npm run bundle'],
    ['a home directory', 'cd ~/app && npm run bundle'],
    ['cd -', 'cd apps/web\ncd -\nnpm run bundle'],
    ['a path above the repository', 'cd .. && npm run bundle'],
    ['a popd with nothing pushed', 'popd\nnpm run bundle']
  ] as const) {
    void it(`is a notice for ${label}`, () => {
      const findings = findingsOf({
        [WF]: workflow({ steps: run(command) }),
        ...apps({ test: 'echo' })
      });
      assert.ok(!fires(findings), command);
      assert.equal(
        couldNotResolve(findings),
        'could not resolve bundle: a cd the check cannot follow exactly'
      );
    });
  }

  void it('is a notice for a cd in a condition, with its own reason', () => {
    const findings = findingsOf({
      [WF]: workflow({ steps: run('if cd apps/web; then npm run bundle; fi') }),
      ...apps({ test: 'echo' })
    });
    assert.ok(!fires(findings));
    assert.equal(
      couldNotResolve(findings),
      'could not resolve bundle: a cd in a condition or loop, which may not have run'
    );
  });
});

void describe('B4: a package beyond the walk limits is not resolvable', () => {
  const many = (): Record<string, string> =>
    Object.fromEntries(
      Array.from({ length: 450 }, (_, index) => [`d${String(index).padStart(3, '0')}/keep.txt`, ''])
    );

  void it('is a notice for --filter when the package lies after 450 other directories', () => {
    const findings = findingsOf({
      [WF]: workflow({ steps: run('pnpm --filter zed run bundle') }),
      'package.json': pkg({ test: 'echo' }),
      ...many(),
      'zzz/pkg/package.json': pkg({ bundle: 'echo' }, 'zed')
    });
    assert.ok(!fires(findings));
    assert.match(
      couldNotResolve(findings),
      /^could not resolve bundle: the package walk reached its limit/
    );
  });

  void it('is a notice for -r when the package is deeper than the walk goes', () => {
    const findings = findingsOf({
      [WF]: workflow({ steps: run('pnpm -r run bundle') }),
      'package.json': pkg({ test: 'echo' }),
      'a/b/c/d/e/f/package.json': pkg({ bundle: 'echo' })
    });
    assert.ok(!fires(findings));
    assert.match(couldNotResolve(findings), /package walk reached its limit/);
  });

  void it('still fires when the walk was complete and the script is absent', () => {
    const findings = findingsOf({
      [WF]: workflow({ steps: run('pnpm -r run bundle') }),
      'package.json': pkg({ test: 'echo' }),
      'a/package.json': pkg({ test: 'echo' })
    });
    assert.ok(fires(findings));
  });

  void it('resolves a deep package a declared workspace glob names', () => {
    const findings = findingsOf({
      [WF]: workflow({ steps: run('pnpm -r run bundle') }),
      'pnpm-workspace.yaml': "packages:\n  - 'a/**'\n",
      'package.json': pkg({ test: 'echo' }),
      'a/b/c/d/e/f/package.json': pkg({ bundle: 'echo' })
    });
    assert.ok(!fires(findings));
    assert.equal(couldNotResolve(findings), '');
  });
});

void describe('B5: a checkout path moves the repository', () => {
  const root = { 'package.json': pkg({ test: 'echo' }) };

  void it('resolves a working-directory under a checkout of this repository', () => {
    const steps = `      - uses: ${CHECKOUT}\n        with:\n          path: src\n${run('npm run bundle', 'working-directory: src\n        ')}`;
    assert.ok(
      !fires(findingsOf({ [WF]: workflow({ steps }), 'package.json': pkg({ bundle: 'echo' }) }))
    );
    assert.ok(fires(findingsOf({ [WF]: workflow({ steps }), ...root })));
  });

  void it('resolves a deeper working-directory under the checkout path', () => {
    const steps = `      - uses: ${CHECKOUT}\n        with:\n          path: src\n${run('npm run bundle', 'working-directory: src/apps/web\n        ')}`;
    assert.ok(
      !fires(
        findingsOf({
          [WF]: workflow({ steps }),
          ...root,
          'apps/web/package.json': pkg({ bundle: 'echo' })
        })
      )
    );
  });

  void it('is a notice for a checkout of another repository', () => {
    const steps = `      - uses: ${CHECKOUT}\n        with:\n          repository: acme/other\n          path: other\n${run('npm run bundle', 'working-directory: other\n        ')}`;
    const findings = findingsOf({ [WF]: workflow({ steps }), ...root });
    assert.ok(!fires(findings));
    assert.match(couldNotResolve(findings), /^could not resolve bundle: /);
  });

  void it('is a notice for a step outside the checkout path of this repository', () => {
    const steps = `      - uses: ${CHECKOUT}\n        with:\n          path: src\n${run('npm run bundle')}`;
    const findings = findingsOf({ [WF]: workflow({ steps }), ...root });
    assert.ok(!fires(findings));
    assert.match(couldNotResolve(findings), /checked out to src/);
  });

  void it('is a notice when the checkout path is an expression', () => {
    const steps = `      - uses: ${CHECKOUT}\n        with:\n          path: \${{ inputs.dir }}\n${run('npm run bundle')}`;
    const findings = findingsOf({ [WF]: workflow({ steps }), ...root });
    assert.ok(!fires(findings));
    assert.match(couldNotResolve(findings), /a checkout path the check cannot read/);
  });

  void it('leaves a plain checkout as it was', () => {
    const steps = `      - uses: ${CHECKOUT}\n${run('npm run bundle')}`;
    assert.ok(fires(findingsOf({ [WF]: workflow({ steps }), ...root })));
  });
});

void describe('B6: a callable workflow with another trigger runs in this repository', () => {
  const steps = run('npm run bundle');
  const files = { 'package.json': pkg({ test: 'echo' }) };

  for (const other of [
    'push:\n    branches: [main]',
    'workflow_dispatch:',
    'release:\n    types: [published]'
  ]) {
    void it(`fires with workflow_call and ${other.split(':')[0]}`, () => {
      const on = `on:\n  workflow_call:\n  ${other}\n`;
      assert.ok(fires(findingsOf({ [WF]: workflow({ on, steps }), ...files })));
    });
  }

  void it('stays a notice when workflow_call is the only trigger', () => {
    const findings = findingsOf({
      [WF]: workflow({ on: 'on:\n  workflow_call:\n', steps }),
      ...files
    });
    assert.ok(!fires(findings));
    assert.match(
      couldNotResolve(findings),
      /^could not resolve bundle: a callable workflow with no same-repository caller/
    );
  });
});
