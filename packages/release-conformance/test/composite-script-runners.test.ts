import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';

import { runChecks } from '../src/engine.ts';
import { liveProfile } from './helpers/live-profile.ts';

// A job holding `id-token: write` has the scripts a script runs read for a registry runner, one after the
// other. The steps of a local composite action the job uses are read the same way.

const scratch: string[] = [];
after(() => {
  for (const path of scratch) rmSync(path, { recursive: true, force: true });
});

const CREDENTIALED = 'runner/registry-fetch-with-credential';
const WF = '.github/workflows/ci.yml';
const CALLEE = '.github/workflows/callee.yml';

const runnerIds = (files: Record<string, string>): string[] => {
  const root = mkdtempSync(join(tmpdir(), 'composite-scripts-'));
  scratch.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return runChecks({
    root,
    profile: liveProfile(),
    context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
  })
    .findings.filter((f) => f.ruleId.startsWith('runner/'))
    .map((f) => f.ruleId);
};

const HEAD = 'on:\n  push:\n    branches: [main]\npermissions: {}\n';
const job = ({
  permissions,
  env = '',
  steps
}: {
  permissions: string;
  env?: string;
  steps: string;
}): string =>
  `${HEAD}jobs:\n  ci:\n    runs-on: ubuntu-latest\n    permissions:\n      ${permissions}\n${env}    steps:\n${steps}`;
const ID_TOKEN = 'id-token: write';
const CONTENTS = 'contents: read';
const SECRET_ENV = '    env:\n      TOK: ${{ secrets.DEPLOY }}\n';

const composite = (command: string): string =>
  `runs:\n  using: composite\n  steps:\n    - run: ${command}\n      shell: bash\n`;
const usesAction = (name: string): string => `      - uses: ./.github/actions/${name}\n`;
const actionFile = (name: string): string => `.github/actions/${name}/action.yml`;

/** `outer` runs `inner`, which fetches a tool from the registry at run time. */
const scripts = {
  'package.json': JSON.stringify({ scripts: { outer: 'npm run inner', inner: 'npx tool' } })
};

void describe('scripts run by a local composite action', () => {
  void it('a job holding id-token: write reads the script a script runs', () => {
    assert.deepEqual(
      runnerIds({
        [WF]: job({ permissions: ID_TOKEN, steps: usesAction('prep') }),
        [actionFile('prep')]: composite('npm run outer'),
        ...scripts
      }),
      [CREDENTIALED]
    );
  });

  void it('a job without id-token: write reads one script only, credential or not', () => {
    for (const files of [
      { [WF]: job({ permissions: CONTENTS, env: SECRET_ENV, steps: usesAction('prep') }) },
      { [WF]: job({ permissions: CONTENTS, steps: usesAction('prep') }) }
    ])
      assert.deepEqual(
        runnerIds({ ...files, [actionFile('prep')]: composite('npm run outer'), ...scripts }),
        []
      );
  });

  void it('the first script is read in every job', () => {
    assert.deepEqual(
      runnerIds({
        [WF]: job({ permissions: CONTENTS, steps: usesAction('prep') }),
        [actionFile('prep')]: composite('npm run inner'),
        ...scripts
      }).length,
      1
    );
  });

  void it('an action another action uses is read with the job that reaches it', () => {
    assert.deepEqual(
      runnerIds({
        [WF]: job({ permissions: ID_TOKEN, steps: usesAction('outer-action') }),
        [actionFile('outer-action')]:
          `runs:\n  using: composite\n  steps:\n    - uses: ./.github/actions/prep\n`,
        [actionFile('prep')]: composite('npm run outer'),
        ...scripts
      }),
      [CREDENTIALED]
    );
  });

  void it('an action one job with id-token: write uses is read for it whatever another job holds', () => {
    const second =
      '  plain:\n    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n    steps:\n' +
      usesAction('prep');
    assert.deepEqual(
      runnerIds({
        [WF]: job({ permissions: ID_TOKEN, steps: usesAction('prep') }) + second,
        [actionFile('prep')]: composite('npm run outer'),
        ...scripts
      }),
      [CREDENTIALED]
    );
  });

  void it('id-token: write granted by a calling job reaches the called workflow', () => {
    const callee = `on:\n  workflow_call:\njobs:\n  inner:\n    runs-on: ubuntu-latest\n    steps:\n${usesAction('prep')}`;
    const caller = `${HEAD}jobs:\n  call:\n    permissions:\n      id-token: write\n    uses: ./${CALLEE}\n`;
    assert.deepEqual(
      runnerIds({
        [WF]: caller,
        [CALLEE]: callee,
        [actionFile('prep')]: composite('npm run outer'),
        ...scripts
      }),
      [CREDENTIALED]
    );
  });
});
