import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';

import type { CheckResult, Finding } from '../src/types.ts';

import { runChecks } from '../src/engine.ts';
import { scanRepo } from '../src/repo-scan.ts';
import { analyzeShell } from '../src/shell-commands.ts';
import { liveProfile } from './helpers/live-profile.ts';

const suite = (name: string, body: () => void): void => {
  void describe(name, body);
};
const test = (name: string, body: () => void): void => {
  void it(name, body);
};

const scratch: string[] = [];
after(() => {
  for (const path of scratch) rmSync(path, { recursive: true, force: true });
});

const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'unconfined-'));
  scratch.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

const run = (files: Record<string, string>): CheckResult =>
  runChecks({
    root: tree(files),
    profile: liveProfile(),
    context: {
      defaultBranch: 'main',
      repository: 'example-org/example',
      today: '2030-01-01'
    }
  });

const WF = '.github/workflows/ci.yml';
const TOKEN = '${{ secrets.NPM_TOKEN }}';
const ids = (found: Finding[]): string[] => found.map((f) => f.ruleId).sort();
const errorIds = (result: CheckResult): string[] =>
  ids(result.findings.filter((f) => f.severity === 'error'));
const noticeIds = (result: CheckResult): string[] =>
  ids(result.findings.filter((f) => f.severity === 'notice'));

const PUSH = 'on:\n  push:\n    branches: [main]\npermissions: {}\n';
const job = ({ steps, extra = '' }: { steps: string; extra?: string }): string =>
  `${PUSH}jobs:\n  build:\n    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n${extra}    steps:\n${steps}`;

suite('analyzeShell: what a token step may run', () => {
  const other = (text: string): boolean => analyzeShell({ text }).runsOther;

  test('an install is confined only without lifecycle scripts', () => {
    assert.equal(other('npm ci --ignore-scripts'), false);
    assert.equal(other('npm install --ignore-scripts'), false);
    assert.equal(other('yarn install --ignore-scripts'), false);
    assert.equal(other('yarn --ignore-scripts'), false);
    assert.equal(other('npm_config_ignore_scripts=true npm ci'), false);
    assert.equal(other('npm ci'), true);
    assert.equal(other('yarn'), true);
    assert.equal(other('npm ci --ignore-scripts --no-ignore-scripts'), true);
    assert.equal(other('npm install-test --ignore-scripts'), true);
  });

  test('a pnpm install must also skip the pnpmfile, because pnpm runs it despite --ignore-scripts', () => {
    assert.equal(other('pnpm install --ignore-scripts --ignore-pnpmfile'), false);
    assert.equal(other('pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile'), false);
    assert.equal(other('pnpm install --ignore-scripts'), true);
    assert.equal(other('pnpm install --ignore-pnpmfile'), true);
    assert.equal(other('pnpm install --ignore-scripts --ignore-pnpmfile=false'), true);
    assert.equal(
      other('pnpm install --ignore-scripts --ignore-pnpmfile --no-ignore-pnpmfile'),
      true
    );
  });

  test('a script of any name, an unknown command and a build are not confined', () => {
    for (const text of [
      'pnpm run deploy',
      'npm run anything',
      'pnpm build',
      'node scripts/x.mjs',
      './scripts/deploy.sh',
      'bash scripts/deploy.sh',
      'python3 tool.py',
      'make release'
    ])
      assert.equal(other(text), true, text);
  });

  test('a shell function that forwards its arguments to a confined install, and case patterns, are plain shell', () => {
    const text =
      'install() {\n  pnpm "$@" install --frozen-lockfile --ignore-scripts --ignore-pnpmfile\n}\nfor w in a b; do\n  case "$w" in\n    a | b) install --dir x ;;\n    *) exit 1 ;;\n  esac\ndone\n';
    assert.equal(other(text), false);
  });

  test('plain file handling around a confined install is harmless', () => {
    const text =
      'f="$(mktemp)"\ntrap \'rm -f "$f"\' EXIT\nprintf "x" > "$f"\nNPM_CONFIG_USERCONFIG="$f" pnpm install --ignore-scripts --ignore-pnpmfile\nrm -f "$f"\n';
    assert.equal(other(text), false);
  });
});

suite('analyzeShell: release tools that publish', () => {
  const publishes = (text: string): boolean => analyzeShell({ text }).publishes;

  test('semantic-release, release-it and np publish, directly and through a runner', () => {
    for (const text of [
      'semantic-release',
      'npx semantic-release',
      'npx semantic-release@24',
      'pnpm exec semantic-release',
      'pnpm semantic-release',
      'release-it --ci',
      'npx release-it minor',
      'np',
      'npx np patch',
      'yarn np',
      './node_modules/.bin/np'
    ])
      assert.equal(publishes(text), true, text);
  });

  test('np is matched as the command word only', () => {
    for (const text of [
      'echo np',
      'npm install',
      'git push np',
      'np-helper run',
      'cat np.txt',
      'npx npm-check',
      'pnpm run np'
    ])
      assert.equal(publishes(text), false, text);
  });

  test('a dry run or preview publishes nothing', () => {
    for (const text of [
      'semantic-release --dry-run',
      'npx release-it --dry-run',
      'np --preview',
      'semantic-release -d'
    ])
      assert.equal(publishes(text), false, text);
  });
});

suite('publish detection reaches a script and the token rules follow', () => {
  const scriptPublisher = (script: string): Record<string, string> => ({
    [WF]: `on:\n  push:\n    branches: [main]\npermissions:\n  contents: read\njobs:\n  release:\n    runs-on: ubuntu-latest\n    environment: npm-publish\n    env:\n      NODE_AUTH_TOKEN: ${TOKEN}\n    steps:\n      - run: npm ci\n      - run: npm run build\n      - run: npm run semantic-release\n`,
    'package.json': JSON.stringify({ scripts: { 'semantic-release': script, build: 'tsc' } })
  });

  test('a token job that installs, builds and runs a script that runs semantic-release is a never-waivable finding', () => {
    const result = run(scriptPublisher('semantic-release'));
    assert.deepEqual(errorIds(result), ['publisher/token-with-code']);
  });

  test('a marker cannot waive it', () => {
    const files = scriptPublisher('semantic-release');
    files[WF] =
      `# release-conformance-exception: publisher/token-with-code until 2030-06-01 reviewed\n${files[WF]}`;
    const result = run(files);
    assert.ok(errorIds(result).includes('publisher/token-with-code'));
    assert.ok(errorIds(result).includes('exception/invalid'));
  });

  test('a script that does not run a release tool leaves the job unclassified, and the job env still reaches code', () => {
    const result = run(scriptPublisher('echo hi'));
    assert.deepEqual(errorIds(result), ['publisher/npm-token-unconfined']);
  });

  test('release-it and np scripts classify the job as a publisher too', () => {
    for (const script of ['release-it --ci', 'np']) {
      const result = run(scriptPublisher(script));
      assert.deepEqual(errorIds(result), ['publisher/token-with-code'], script);
    }
  });

  test('with id-token: write the same shape is id-token-with-code', () => {
    const files = scriptPublisher('semantic-release');
    files[WF] = (files[WF] ?? '')
      .replace('contents: read\njobs', 'contents: read\njobs')
      .replace(
        '    environment: npm-publish\n',
        '    environment: npm-publish\n    permissions:\n      id-token: write\n'
      );
    const result = run(files);
    assert.ok(errorIds(result).includes('publisher/id-token-with-code'));
  });
});

suite('npm-token-unconfined across local actions', () => {
  const useAction = (action: string, withLines = ''): Record<string, string> => ({
    [WF]: job({
      steps: `      - uses: ./.github/actions/setup\n        with:\n          npm-token: ${TOKEN}\n${withLines}      - run: pnpm run build\n`
    }),
    '.github/actions/setup/action.yml': action
  });

  const action = (steps: string): string =>
    `name: setup\ninputs:\n  npm-token:\n    required: false\nruns:\n  using: composite\n  steps:\n${steps}`;

  test('an action that keeps the token to one install without scripts is confined (notice only), the setup-action shape', () => {
    const result = run(
      useAction(
        action(
          `    - shell: bash\n      env:\n        NPM_TOKEN: \${{ inputs.npm-token }}\n      run: |\n        rc="$(mktemp)"\n        trap 'rm -f "$rc"' EXIT\n        printf '//registry.npmjs.org/:_authToken=%s\\n' "$NPM_TOKEN" > "$rc"\n        NPM_CONFIG_USERCONFIG="$rc" pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile\n`
        )
      )
    );
    assert.deepEqual(errorIds(result), []);
    assert.deepEqual(noticeIds(result), ['publisher/unclassified-npm-token']);
  });

  test('an action that writes the token to GITHUB_ENV leaks it', () => {
    const result = run(
      useAction(
        action(
          `    - shell: bash\n      run: echo "NODE_AUTH_TOKEN=\${{ inputs.npm-token }}" >> "$GITHUB_ENV"\n`
        )
      )
    );
    assert.deepEqual(errorIds(result), ['publisher/npm-token-unconfined']);
    assert.match(
      result.findings.find((f) => f.ruleId === 'publisher/npm-token-unconfined')?.message ?? '',
      /local action/
    );
  });

  test('an action that hands the token to an install with scripts leaks it', () => {
    const result = run(
      useAction(
        action(
          `    - shell: bash\n      env:\n        NPM_TOKEN: \${{ inputs.npm-token }}\n      run: pnpm install --frozen-lockfile --ignore-pnpmfile\n`
        )
      )
    );
    assert.deepEqual(errorIds(result), ['publisher/npm-token-unconfined']);
  });

  test('an action step that never names the token input is not counted', () => {
    const result = run(
      useAction(
        action(
          `    - shell: bash\n      run: pnpm run build\n    - shell: bash\n      env:\n        NPM_TOKEN: \${{ inputs.npm-token }}\n      run: npm ci --ignore-scripts\n`
        )
      )
    );
    assert.deepEqual(errorIds(result), []);
  });

  test('a token passed as the step env of a local action reaches every step of the action', () => {
    const files = {
      [WF]: job({
        steps: `      - uses: ./.github/actions/setup\n        env:\n          NPM_TOKEN: ${TOKEN}\n`
      }),
      '.github/actions/setup/action.yml': action(`    - shell: bash\n      run: pnpm run build\n`)
    };
    assert.deepEqual(errorIds(run(files)), ['publisher/npm-token-unconfined']);
  });
});

suite('npm-token-unconfined waiver and scan facts', () => {
  const leaking = (marker: string): Record<string, string> => ({
    [WF]: `${marker}${job({ steps: '      - run: pnpm run build\n', extra: `    env:\n      NODE_AUTH_TOKEN: ${TOKEN}\n` })}`
  });

  test('a dated marker that names who confirmed the scope waives it', () => {
    const result = run(
      leaking(
        '# release-conformance-exception: publisher/npm-token-unconfined until 2030-06-01 read-only token, scope confirmed by the registry owner in the settings page\n'
      )
    );
    assert.deepEqual(errorIds(result), []);
    assert.equal(result.exceptions.length, 1);
    assert.equal(result.exceptions[0]?.ruleId, 'publisher/npm-token-unconfined');
  });

  test('without the marker the finding names the reach and what a marker must say', () => {
    const result = run(leaking(''));
    const message =
      result.findings.find((f) => f.ruleId === 'publisher/npm-token-unconfined')?.message ?? '';
    assert.match(message, /job or workflow `env`/);
    assert.match(message, /who confirmed the token's scope/);
  });

  test('the reach is recorded per job, and a confined token records none', () => {
    const open = scanRepo({ root: tree(leaking('')) }).files[0]?.jobs[0];
    assert.equal(open?.npmTokenReach.length, 1);
    const confined = scanRepo({
      root: tree({
        [WF]: job({
          steps: `      - run: npm ci --ignore-scripts\n        env:\n          NPM_TOKEN: ${TOKEN}\n`
        })
      })
    }).files[0]?.jobs[0];
    assert.equal(confined?.holdsNpmToken, true);
    assert.deepEqual(confined?.npmTokenReach, []);
  });

  test('a token on a third-party action step is not a reach, and a job with no token has none', () => {
    const files = {
      [WF]: job({
        steps: `      - uses: actions/setup-node@0000000000000000000000000000000000000000\n        with:\n          token: ${TOKEN}\n      - run: pnpm run build\n`
      })
    };
    assert.deepEqual(errorIds(run(files)), []);
  });
});
