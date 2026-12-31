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

const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'unfollowed-'));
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

/** A publish was found by reading the script, whatever the job's credential. */
const publishFound = (findings: Finding[]): boolean =>
  findings.some((f) => f.ruleId === 'publisher/environment' && f.severity === 'error');

const unconfined = (findings: Finding[]): boolean =>
  findings.some((f) => f.ruleId === 'publisher/npm-token-unconfined');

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

/** `packages/a` publishes through `release`; nothing else defines it. */
const publisherInA = {
  'package.json': pkg({ test: 'echo' }),
  'packages/a/package.json': pkg({ release: 'npm publish' })
};

void describe('N1: a cd the check does not follow never hides a publish', () => {
  const forms: Record<string, string> = {
    'a redirect on the cd': 'cd packages/a > /dev/null\nnpm run release',
    'a stderr redirect and `|| true`': 'cd packages/a 2>/dev/null || true\nnpm run release',
    'a return to the workspace, then a literal cd':
      'cd packages/b\nnpm run build\ncd "$GITHUB_WORKSPACE"\ncd packages/a\nnpm run release',
    'a return through the expression, then a literal cd':
      'cd packages/b\ncd ${{ github.workspace }}\ncd packages/a\nnpm run release',
    'cd - then a literal cd': 'cd packages/b\ncd -\ncd packages/a\nnpm run release',
    'a cd in a one-line if': 'if [ -d packages/a ]; then cd packages/a; fi\nnpm run release',
    'a cd inside a loop': 'while true; do cd packages/a; npm run release; done'
  };
  for (const kind of KINDS) {
    for (const [name, command] of Object.entries(forms)) {
      void it(`finds the publish behind ${name} (${kind} job)`, () => {
        const findings = findingsOf({
          [WF]: workflow({ kind, steps: run(command) }),
          ...publisherInA
        });
        assert.ok(publishFound(findings), JSON.stringify(findings.map((f) => f.ruleId)));
        assert.ok(!unconfined(findings));
      });
    }
  }

  void it('reads the directory a plain cd would have named even when another candidate disagrees', () => {
    const findings = findingsOf({
      [WF]: workflow({
        kind: 'id',
        steps: run('while true; do cd packages/a; npm run release; done')
      }),
      'package.json': pkg({ release: 'echo not the publish' }),
      'packages/a/package.json': pkg({ release: 'npm publish' })
    });
    assert.ok(publishFound(findings));
  });

  void it('follows a cd with a redirect and a return to the workspace exactly', () => {
    const files = {
      'package.json': pkg({ test: 'echo' }),
      'packages/a/package.json': pkg({ build: 'echo' })
    };
    const defined = findingsOf({
      [WF]: workflow({
        kind: 'id',
        steps: run(
          'cd packages/b\ncd "$GITHUB_WORKSPACE"\ncd packages/a > /dev/null\nnpm run build'
        )
      }),
      ...files
    });
    assert.ok(!fires(defined));
    const absent = findingsOf({
      [WF]: workflow({
        kind: 'id',
        steps: run('cd packages/b\ncd "$GITHUB_WORKSPACE"\ncd packages/a > /dev/null\nnpm run nope')
      }),
      ...files
    });
    assert.ok(fires(absent));
  });

  void it('stays a notice when the script is absent from every candidate directory', () => {
    for (const command of [
      'cd packages/b\ncd -\ncd packages/a\nnpm run nope',
      'if [ -d packages/a ]; then cd packages/a; fi\nnpm run nope',
      'while true; do cd packages/a; npm run nope; done'
    ]) {
      const findings = findingsOf({
        [WF]: workflow({ kind: 'id', steps: run(command) }),
        ...publisherInA
      });
      assert.ok(!fires(findings), command);
    }
  });

  void it('does not treat the workspace as the repository when a checkout path moves it', () => {
    const findings = findingsOf({
      [WF]: workflow({
        kind: 'id',
        steps:
          '      - uses: actions/checkout@0000000000000000000000000000000000000000\n        with:\n          path: repo\n' +
          run('cd "$GITHUB_WORKSPACE"\nnpm run nope')
      }),
      'package.json': pkg({ test: 'echo' })
    });
    assert.ok(!fires(findings));
  });
});

void describe('N2: a step of a local composite action is placed by its own directory', () => {
  const composite = (step: string): string =>
    `name: x\ninputs:\n  dir:\n    default: apps/web\nruns:\n  using: composite\n  steps:\n${step}`;
  const caller = '      - uses: ./.github/actions/x\n';
  const web = {
    'package.json': pkg({ test: 'echo' }),
    'apps/web/package.json': pkg({ build: 'echo' })
  };

  for (const kind of KINDS) {
    void it(`passes a script defined in the literal working-directory (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, steps: caller }),
        [ACTION]: composite(
          '    - shell: bash\n      working-directory: apps/web\n      run: npm run build\n'
        ),
        ...web
      });
      assert.ok(!fires(findings));
    });

    for (const directory of ['${{ inputs.dir }}', '${{ github.action_path }}']) {
      void it(`is a notice for working-directory ${directory} (${kind} job)`, () => {
        const findings = findingsOf({
          [WF]: workflow({ kind, steps: caller }),
          [ACTION]: composite(
            `    - shell: bash\n      working-directory: ${directory}\n      run: npm run build\n`
          ),
          ...web
        });
        assert.ok(!fires(findings));
      });
    }

    void it(`reads the publish behind a literal working-directory (${kind} job)`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind, steps: caller }),
        [ACTION]: composite(
          '    - shell: bash\n      working-directory: packages/a\n      run: npm run release\n'
        ),
        ...publisherInA
      });
      assert.ok(publishFound(findings));
    });
  }

  void it('fires when the script is absent from a literal working-directory', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', steps: caller }),
      [ACTION]: composite(
        '    - shell: bash\n      working-directory: apps/web\n      run: npm run nope\n'
      ),
      ...web
    });
    assert.ok(fires(findings));
  });

  void it('ignores the calling job directory, which a composite step does not inherit', () => {
    const findings = findingsOf({
      [WF]: `${PUSH}permissions: {}\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    permissions:\n      id-token: write\n    defaults:\n      run:\n        working-directory: apps/web\n    steps:\n${caller}`,
      [ACTION]: composite('    - shell: bash\n      run: npm run test\n'),
      ...web
    });
    assert.ok(!fires(findings));
  });
});

void describe('a nested --if-present on an absent script', () => {
  // `release` calls `inner`, which no package.json defines.
  const files = {
    'package.json': pkg({ release: 'npm run inner --if-present', test: 'echo' })
  };

  void it('is a notice when the lookup is exact: nothing runs', () => {
    const findings = findingsOf({
      [WF]: workflow({ kind: 'id', steps: run('npm run release') }),
      ...files
    });
    assert.ok(!fires(findings));
  });

  for (const command of [
    'if [ -d packages/a ]; then cd packages/a; fi\nnpm run release',
    'while true; do cd packages/a; npm run release; done'
  ]) {
    void it(`still fires when the lookup is inexact: ${command.split('\n')[0]}`, () => {
      const findings = findingsOf({
        [WF]: workflow({ kind: 'id', steps: run(command) }),
        ...files
      });
      assert.ok(fires(findings));
    });
  }
});
