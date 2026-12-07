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
    // Yarn runs the repository's own release file on every command, so it is never confined.
    assert.equal(other('yarn install --ignore-scripts'), true);
    assert.equal(other('yarn --ignore-scripts'), true);
    assert.equal(other('bun install --ignore-scripts'), true);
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
    files[WF] = (files[WF] ?? '').replace(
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

  test('a job with no token has no reach, and a GitHub token on an action step is not an npm token', () => {
    const files = {
      [WF]: job({
        steps: `      - uses: actions/setup-node@0000000000000000000000000000000000000000\n        with:\n          token: \${{ secrets.GITHUB_TOKEN }}\n      - run: pnpm run build\n`
      })
    };
    assert.deepEqual(errorIds(run(files)), []);
  });
});

/** One workflow job, one step; reports the error ids the checker gives it. */
const verdict = ({ steps, extra = '' }: { steps: string; extra?: string }): string[] =>
  errorIds(run({ [WF]: job({ steps, extra }) }));
const LEAK = ['publisher/npm-token-unconfined'];
const stepEnv = (command: string): string =>
  `      - run: |\n          ${command}\n        env:\n          NODE_AUTH_TOKEN: ${TOKEN}\n`;

suite('a token on any action step that is not a readable local action is a reach', () => {
  const uses = (action: string, withText = ''): string =>
    `      - uses: ${action}\n${withText}        env:\n          NODE_AUTH_TOKEN: ${TOKEN}\n`;

  test('setup-node, pnpm/action-setup, a docker image and a build action all leak', () => {
    const pin = '@0000000000000000000000000000000000000000';
    for (const step of [
      uses(
        `actions/setup-node${pin}`,
        '        with:\n          registry-url: https://registry.npmjs.org\n'
      ),
      uses(`pnpm/action-setup${pin}`, '        with:\n          run_install: true\n'),
      uses('docker://ghcr.io/example-org/builder:1'),
      uses(`example-org/build-everything${pin}`)
    ])
      assert.deepEqual(verdict({ steps: step }), LEAK, step);
  });

  test('a token handed to an action through with leaks, including a docker build secret', () => {
    const steps = `      - uses: docker/build-push-action@0000000000000000000000000000000000000000\n        with:\n          secrets: npm_token=${TOKEN}\n`;
    assert.deepEqual(verdict({ steps }), LEAK);
  });

  test('an inner action of a local action leaks when it receives the token input', () => {
    const files = {
      [WF]: job({
        steps: `      - uses: ./.github/actions/setup\n        with:\n          npm-token: ${TOKEN}\n`
      }),
      '.github/actions/setup/action.yml':
        'name: setup\ninputs:\n  npm-token:\n    required: false\nruns:\n  using: composite\n  steps:\n    - uses: example-org/tool@0000000000000000000000000000000000000000\n      with:\n        token: ${{ inputs.npm-token }}\n'
    };
    assert.deepEqual(errorIds(run(files)), LEAK);
  });
});

suite('confinement is an allowlist', () => {
  test('build, test and container tools the denylist never knew all leak', () => {
    for (const command of [
      'turbo build',
      'jest',
      'tsc',
      'vitest run',
      'docker build --build-arg NPM_TOKEN=$NODE_AUTH_TOKEN .',
      'docker run -e NODE_AUTH_TOKEN builder-image',
      'docker compose up --build',
      'pip install -r requirements.txt',
      'env FOO=1 turbo build',
      'time turbo build',
      'sudo turbo build',
      'exec turbo build',
      'command turbo build',
      'ls packages | xargs turbo build',
      'nix develop -c turbo build',
      'sh -c "turbo build"',
      'CI=1 turbo build',
      '( turbo build )',
      'if turbo build; then echo ok; fi',
      'turbo build || true',
      '$BUILD_CMD',
      '"$BUILD_CMD" --all',
      '${{ inputs.build_command }}',
      'pnpm install --ignore-scripts --ignore-pnpmfile && turbo build',
      'git submodule update --init',
      'python3.12 x.py',
      'pwsh -Command Invoke-Build',
      'fish -c build',
      'pnpm exec some-tool',
      'nx build',
      'changeset version',
      'lerna run build',
      'make'
    ])
      assert.deepEqual(verdict({ steps: stepEnv(command) }), LEAK, command);
  });

  test('a registry runner is a reach too (it also draws its own finding)', () => {
    assert.ok(verdict({ steps: stepEnv('npx some-tool') }).includes(LEAK[0] ?? ''));
  });

  test('a function whose body builds leaks, and a call to an inert function does not', () => {
    const body = (command: string): string =>
      `      - run: |\n          step() {\n            ${command}\n          }\n          step\n        env:\n          NODE_AUTH_TOKEN: ${TOKEN}\n`;
    assert.deepEqual(verdict({ steps: body('turbo build') }), LEAK);
    assert.deepEqual(verdict({ steps: body('echo hi') }), []);
  });

  test('a case arm that builds leaks, and its pattern words are not commands', () => {
    const arm = (command: string): string =>
      `      - run: |\n          case "$X" in\n            a|b) ${command} ;;\n            *) exit 1 ;;\n          esac\n        env:\n          NODE_AUTH_TOKEN: ${TOKEN}\n`;
    assert.deepEqual(verdict({ steps: arm('turbo build') }), LEAK);
    assert.deepEqual(verdict({ steps: arm('echo hi') }), []);
  });

  test('a confined install and the inert list stay confined', () => {
    for (const command of [
      'npm ci --ignore-scripts',
      'pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile',
      'echo hi',
      'test -f package.json && echo ok',
      'export FOO=1'
    ])
      assert.deepEqual(verdict({ steps: stepEnv(command) }), [], command);
  });

  test('a shell other than bash or sh leaks, and so does a path-prefixed package manager', () => {
    for (const shell of ['python', 'pwsh'])
      assert.deepEqual(
        verdict({
          steps: `      - shell: ${shell}\n        run: echo hi\n        env:\n          NODE_AUTH_TOKEN: ${TOKEN}\n`
        }),
        LEAK,
        shell
      );
    for (const command of [
      './tools/npm ci --ignore-scripts',
      './node_modules/.bin/pnpm install --ignore-scripts --ignore-pnpmfile'
    ])
      assert.deepEqual(verdict({ steps: stepEnv(command) }), LEAK, command);
  });

  test('a global install runs the package scripts, so it leaks', () => {
    for (const command of ['npm install -g some-tool', 'pnpm add -g some-tool', 'npm i -g .'])
      assert.deepEqual(verdict({ steps: stepEnv(command) }), LEAK, command);
  });
});

suite('an expression before the command does not hide the command', () => {
  test('the command is read after `NAME=${{ ... }}`', () => {
    for (const command of [
      'NPM_TOKEN=${{ secrets.NPM_TOKEN }} pnpm build',
      'NPM_TOKEN=${{ secrets.NPM_TOKEN }} pnpm install',
      'NPM_TOKEN=${{ secrets.NPM_TOKEN }} node build.js'
    ])
      assert.deepEqual(verdict({ steps: `      - run: ${command}\n` }), LEAK, command);
  });

  test('the same form before an install and a publish is the never-waivable finding', () => {
    const steps =
      '      - run: NODE_AUTH_TOKEN=${{ secrets.NPM_TOKEN }} pnpm install\n      - run: NODE_AUTH_TOKEN=${{ secrets.NPM_TOKEN }} npm publish\n';
    const text = `${PUSH}jobs:\n  release:\n    runs-on: ubuntu-latest\n    environment: npm-publish\n    permissions:\n      contents: read\n    steps:\n${steps}`;
    assert.deepEqual(errorIds(run({ [WF]: text })), ['publisher/token-with-code']);
  });

  test('the parser sees the command after the expression', () => {
    const facts = analyzeShell({ text: 'NPM_TOKEN=${{ secrets.NPM_TOKEN }} npm publish' });
    assert.equal(facts.publishes, true);
  });
});

suite('a dry-run publish does not hide a reachable token', () => {
  const publishJob = (command: string): string =>
    `${PUSH}jobs:\n  release:\n    runs-on: ubuntu-latest\n    environment: npm-publish\n    permissions:\n      contents: read\n    env:\n      NODE_AUTH_TOKEN: ${TOKEN}\n    steps:\n      - run: bash build.sh\n      - run: ${command}\n`;

  test('npm and pnpm dry runs leave the unconfined finding', () => {
    for (const command of ['npm publish --dry-run', 'pnpm publish --dry-run --no-git-checks'])
      assert.ok(errorIds(run({ [WF]: publishJob(command) })).includes(LEAK[0] ?? ''), command);
  });

  test('a dry-run-only job is not publishing for the strong form: only the unconfined finding fires', () => {
    assert.deepEqual(errorIds(run({ [WF]: publishJob('npm publish --dry-run') })), LEAK);
  });

  test('a live publish with an unknown command is the never-waivable finding', () => {
    assert.ok(
      errorIds(run({ [WF]: publishJob('npm publish') })).includes('publisher/token-with-code')
    );
  });

  test('a live publish is judged by the never-waivable rules, as before', () => {
    assert.ok(!errorIds(run({ [WF]: publishJob('npm publish') })).includes(LEAK[0] ?? ''));
  });

  test('the parser tells a dry run from a live publish', () => {
    assert.equal(analyzeShell({ text: 'npm publish --dry-run' }).livePublishes, false);
    assert.equal(analyzeShell({ text: 'npm publish --dry-run' }).publishes, true);
    assert.equal(analyzeShell({ text: 'npm publish' }).livePublishes, true);
  });
});

suite('writes that carry the token to later steps are reaches', () => {
  test('every shared-file and state write leaks', () => {
    for (const command of [
      'echo "//registry.npmjs.org/:_authToken=${NODE_AUTH_TOKEN}" >> "$NPM_CONFIG_USERCONFIG"',
      'echo "//registry.npmjs.org/:_authToken=${NODE_AUTH_TOKEN}" > packages/app/.npmrc',
      'echo "npmAuthToken: ${NODE_AUTH_TOKEN}" >> .yarnrc.yml',
      'echo "$NODE_AUTH_TOKEN" > token.txt',
      'printenv NODE_AUTH_TOKEN > /tmp/t',
      'echo "token=${NODE_AUTH_TOKEN}" >> "$GITHUB_OUTPUT"',
      'sed -i "s/__TOKEN__/${NODE_AUTH_TOKEN}/" .npmrc',
      'cp t ~/.npmrc',
      'mv t .npmrc',
      'echo x | tee -- ~/.npmrc',
      'echo x | dd of=.npmrc',
      'npm config set //registry.npmjs.org/:_authToken "$NODE_AUTH_TOKEN"',
      'npm config set k v --location=project',
      'npm --location=project config set k v',
      'npm config set k v --userconfig .npmrc'
    ])
      assert.deepEqual(verdict({ steps: stepEnv(command) }), LEAK, command);
  });

  test('a temporary file the step removes is private; one it leaves behind is not', () => {
    const tmp = (tail: string): string =>
      `      - run: |\n          rc="$(mktemp)"\n          printf x > "$rc"\n          NPM_CONFIG_USERCONFIG="$rc" pnpm install --ignore-scripts --ignore-pnpmfile\n${tail}        env:\n          NODE_AUTH_TOKEN: ${TOKEN}\n`;
    assert.deepEqual(verdict({ steps: tmp('          rm -f "$rc"\n') }), []);
    assert.deepEqual(verdict({ steps: tmp('') }), LEAK);
  });

  test('a file under RUNNER_TEMP that the step removes with a trap is private too', () => {
    const steps = `      - run: |\n          npmrc="\${RUNNER_TEMP}/rc"\n          trap 'rm -f "\${npmrc}"' EXIT\n          (umask 077; : > "\${npmrc}")\n          read -r -a names <<< "a b"\n          printf x > "\${npmrc}"\n          NPM_CONFIG_USERCONFIG="\${npmrc}" pnpm install --ignore-scripts --ignore-pnpmfile\n        env:\n          NODE_AUTH_TOKEN: ${TOKEN}\n`;
    assert.deepEqual(verdict({ steps }), []);
  });
});

suite('a token handed to a callee or a container is a reach', () => {
  test('a reusable workflow that receives the token as a secret', () => {
    const text = `${PUSH}jobs:\n  build:\n    uses: example-org/workflows/.github/workflows/build.yml@0000000000000000000000000000000000000000\n    secrets:\n      NPM_TOKEN: ${TOKEN}\n`;
    assert.deepEqual(errorIds(run({ [WF]: text })), LEAK);
  });

  test('container.env and services env', () => {
    assert.deepEqual(
      verdict({
        steps: '      - run: pnpm build\n',
        extra: `    container:\n      image: node:24\n      env:\n        NODE_AUTH_TOKEN: ${TOKEN}\n`
      }),
      LEAK
    );
    assert.deepEqual(
      verdict({
        steps: '      - run: pnpm build\n',
        extra: `    services:\n      db:\n        image: postgres\n        env:\n          NPM_TOKEN: ${TOKEN}\n`
      }),
      LEAK
    );
  });
});

suite('a publishing job with a long-lived token and unknown code', () => {
  const publisher = ({ steps, idToken = false }: { steps: string; idToken?: boolean }): string =>
    `${PUSH}jobs:\n  release:\n    runs-on: ubuntu-latest\n    environment: npm-publish\n    permissions:\n      contents: read\n${idToken ? '      id-token: write\n' : ''}    env:\n      NODE_AUTH_TOKEN: ${TOKEN}\n    steps:\n${steps}`;

  test('id-token: write does not switch the rule off', () => {
    for (const build of ['./scripts/build.sh', 'turbo build']) {
      const steps = `      - run: ${build}\n      - run: npm publish --provenance\n`;
      assert.ok(
        errorIds(run({ [WF]: publisher({ steps, idToken: true }) })).includes(
          'publisher/id-token-with-code'
        ),
        build
      );
      assert.ok(
        errorIds(run({ [WF]: publisher({ steps }) })).includes('publisher/token-with-code'),
        build
      );
    }
  });

  const aliasJob = (script: string): Record<string, string> => ({
    [WF]: publisher({ steps: '      - run: npm run ship\n' }),
    'package.json': JSON.stringify({ scripts: { ship: script } })
  });

  test('a script alias is the publish only when its body is nothing but the publish', () => {
    assert.ok(!errorIds(run(aliasJob('changeset publish'))).includes('publisher/token-with-code'));
    for (const body of [
      'pnpm build && changeset publish',
      'node scripts/build.js && npm publish',
      'npm publish && node scripts/notify.js'
    ])
      assert.ok(errorIds(run(aliasJob(body))).includes('publisher/token-with-code'), body);
  });
});

suite('dry-run detection reads the flag value', () => {
  const live = (text: string): boolean => analyzeShell({ text }).livePublishes;

  test('a value that switches the flag off is a live publish', () => {
    for (const text of [
      'npm publish --dry-run false',
      'npm publish --dry-run=false',
      'npm publish --dry-run 0',
      'npm publish --dry-run $DRY',
      'npm publish --dry-run ${{ inputs.dry }}',
      'npm publish --dry-run --no-dry-run',
      'pnpm publish --dry-run=${{ inputs.dry }}'
    ])
      assert.equal(live(text), true, text);
  });

  test('a backslash-escaped flag is read as the shell reads it', () => {
    for (const text of [
      'npm publish --dry-run \\--no-dry-run',
      'pnpm publish --dry-run \\--dry-run=false',
      'npm publish --dry-run --\\no-dry-run'
    ])
      assert.equal(live(text), true, text);
    assert.equal(live('npm publish \\--dry-run'), false);
  });

  test('an OIDC job that installs and publishes with an escaped --no-dry-run is id-token-with-code', () => {
    const files = {
      [WF]: `${PUSH}jobs:\n  release:\n    runs-on: ubuntu-latest\n    environment: npm-publish\n    permissions:\n      id-token: write\n    steps:\n      - run: pnpm install\n      - run: npm publish --dry-run \\--no-dry-run\n`
    };
    assert.ok(errorIds(run(files)).includes('publisher/id-token-with-code'));
  });

  test('a true dry run is still one, and the last flag wins', () => {
    for (const text of [
      'npm publish --dry-run',
      'npm publish --dry-run=true',
      'npm publish --dry-run true',
      'npm publish --no-dry-run --dry-run'
    ])
      assert.equal(live(text), false, text);
  });

  test('an OIDC job that installs and publishes with a switched-off dry run is id-token-with-code', () => {
    for (const command of ['npm publish --dry-run false', 'npm publish --dry-run --no-dry-run']) {
      const files = {
        [WF]: `${PUSH}jobs:\n  release:\n    runs-on: ubuntu-latest\n    environment: npm-publish\n    permissions:\n      id-token: write\n    steps:\n      - run: pnpm install\n      - run: ${command}\n`
      };
      assert.ok(errorIds(run(files)).includes('publisher/id-token-with-code'), command);
    }
  });
});

suite('shell syntax that can wrap code is read, not skipped', () => {
  const other = (text: string): boolean => analyzeShell({ text }).runsOther;

  test('a one-line function definition has its body read', () => {
    assert.equal(other('function build { ./evil.sh; }\nbuild'), true);
    assert.equal(other('function build() { ./evil.sh; }\nbuild'), true);
    assert.equal(other('function build {\n  echo hi\n}\nbuild'), false);
  });

  test('an unquoted trap handler is a reach unless it is - or a function the text defines', () => {
    assert.equal(other('trap ./evil.sh EXIT'), true);
    assert.equal(other('trap cleanup EXIT'), true);
    assert.equal(other('cleanup() { rm -f x; }\ntrap cleanup EXIT'), false);
    assert.equal(other('trap - EXIT'), false);
    assert.equal(other("trap 'rm -f x' EXIT"), false);
  });

  test('a quoted trap handler is read as commands', () => {
    assert.equal(other("trap './evil.sh' EXIT"), true);
  });

  test('>& and &> to a file write it; a descriptor copy does not', () => {
    const writes = (text: string): string[] => analyzeShell({ text }).fileWrites;
    assert.deepEqual(writes('echo token >& .npmrc'), ['.npmrc']);
    assert.deepEqual(writes('echo token >&.npmrc'), ['.npmrc']);
    assert.deepEqual(writes('echo token &> .npmrc'), ['.npmrc']);
    assert.deepEqual(writes('echo hi >&2'), []);
    assert.deepEqual(writes('echo hi 2>&1'), []);
  });
});

suite('override forms of the confined install', () => {
  const other = (text: string): boolean => analyzeShell({ text }).runsOther;

  test('--ignore-pnpmfile false as two words is not confined', () => {
    assert.equal(other('pnpm install --ignore-scripts --ignore-pnpmfile false'), true);
  });

  test('--config.ignore-scripts=false is not confined', () => {
    assert.equal(other('npm ci --ignore-scripts --config.ignore-scripts=false'), true);
  });

  test('a global pnpmfile after --ignore-pnpmfile is not confined', () => {
    assert.equal(
      other('pnpm install --ignore-scripts --ignore-pnpmfile --global-pnpmfile=./hook.cjs'),
      true
    );
  });

  test('a local action that reads toJSON(inputs) reaches the token input', () => {
    const files = {
      [WF]: job({
        steps: `      - uses: ./.github/actions/setup\n        with:\n          npm-token: ${TOKEN}\n`
      }),
      '.github/actions/setup/action.yml': `name: setup\ninputs:\n  npm-token:\n    required: false\nruns:\n  using: composite\n  steps:\n    - shell: bash\n      env:\n        ALL: \${{ toJSON(inputs) }}\n      run: pnpm run build\n`
    };
    assert.deepEqual(errorIds(run(files)), ['publisher/npm-token-unconfined']);
  });
});

suite('actions in a job that publishes with a long-lived token', () => {
  const withAction = (uses: string, extra = ''): Record<string, string> => ({
    [WF]: `${PUSH}jobs:\n  release:\n    runs-on: ubuntu-latest\n    environment: npm-publish\n    permissions:\n      contents: read\n    env:\n      NODE_AUTH_TOKEN: ${TOKEN}\n    steps:\n      - uses: ${uses}\n${extra}      - run: npm publish\n`
  });
  const fires = (files: Record<string, string>): boolean =>
    errorIds(run(files)).includes('publisher/token-with-code');

  test('an action that can run repository or third-party code is code', () => {
    assert.equal(
      fires(
        withAction(
          'actions/github-script@v7',
          "        with:\n          script: require('./build.js')\n"
        )
      ),
      true
    );
    assert.equal(fires(withAction('docker://ghcr.io/example/builder:1')), true);
    assert.equal(fires(withAction('example-org/build-everything@v1')), true);
    assert.equal(fires(withAction('actions/cache@v4')), true);
  });

  test('the five setup actions are not code, at any ref', () => {
    for (const uses of [
      'actions/checkout@v4',
      'actions/setup-node@v4',
      'pnpm/action-setup@v4',
      'actions/upload-artifact@v4',
      'actions/download-artifact@v4',
      'Actions/Checkout@main'
    ])
      assert.equal(fires(withAction(uses)), false, uses);
  });

  test('a lookalike owner, repository or subpath is code', () => {
    for (const uses of [
      'actions-x/checkout@v4',
      'actions/checkout-extra@v4',
      'actions/checkout/sub@v4',
      'pnpm/action-setup-x@v4'
    ])
      assert.equal(fires(withAction(uses)), true, uses);
  });
});

suite(
  'install through pnpm/action-setup, the changesets publish step, traps, dry-run spellings',
  () => {
    const PIN = '0000000000000000000000000000000000000000';
    const publishing = ({ steps, idToken = false }: { steps: string; idToken?: boolean }): string =>
      `${PUSH}jobs:\n  release:\n    runs-on: ubuntu-latest\n    environment: npm-publish\n    permissions:\n      contents: read\n${idToken ? '      id-token: write\n' : ''}    env:\n      NODE_AUTH_TOKEN: ${TOKEN}\n    steps:\n${steps}`;
    const codeFinding = (files: Record<string, string>): string[] =>
      errorIds(run(files)).filter((id) => /token-with-code$/.test(id));
    const setup = (inputs: string): string =>
      `      - uses: pnpm/action-setup@${PIN}\n${inputs}      - run: npm publish\n`;

    test('run_install true, the list form and an expression are an install with scripts', () => {
      for (const inputs of [
        '        with:\n          run_install: true\n',
        '        with:\n          run_install: |\n            - args: [--frozen-lockfile]\n',
        '        with:\n          run_install: ${{ inputs.install }}\n'
      ])
        assert.deepEqual(
          codeFinding({ [WF]: publishing({ steps: setup(inputs) }) }),
          ['publisher/token-with-code'],
          inputs
        );
    });

    test('a real YAML list beside a publish fires, whatever the flags on its entries', () => {
      const list = (entries: string): string => `        with:\n          run_install:\n${entries}`;
      const bare = '            - args: [--frozen-lockfile]\n';
      const scriptsOnly = '            - args: [--frozen-lockfile, --ignore-scripts]\n';
      const safe = '            - args: [--frozen-lockfile, --ignore-scripts, --ignore-pnpmfile]\n';
      assert.deepEqual(codeFinding({ [WF]: publishing({ steps: setup(list(bare)) }) }), [
        'publisher/token-with-code'
      ]);
      // .pnpmfile.cjs is repository code pnpm runs at install, so --ignore-scripts alone is not inert.
      assert.deepEqual(codeFinding({ [WF]: publishing({ steps: setup(list(scriptsOnly)) }) }), [
        'publisher/token-with-code'
      ]);
      assert.deepEqual(
        codeFinding({ [WF]: publishing({ steps: setup(list(safe + scriptsOnly)) }) }),
        ['publisher/token-with-code']
      );
      // Any install beside a publish is code, so both flags on every entry do not clear it.
      assert.deepEqual(codeFinding({ [WF]: publishing({ steps: setup(list(safe + safe)) }) }), [
        'publisher/token-with-code'
      ]);
      assert.deepEqual(codeFinding({ [WF]: publishing({ steps: setup(list(safe + bare)) }) }), [
        'publisher/token-with-code'
      ]);
    });

    const block = (...args: string[]): string =>
      `        with:\n          run_install: |\n            - args: [${args.join(', ')}]\n`;
    const BOTH = ['--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile'];

    test('the documented block form beside a publish fires with both flags and with --ignore-scripts only', () => {
      assert.deepEqual(codeFinding({ [WF]: publishing({ steps: setup(block(...BOTH)) }) }), [
        'publisher/token-with-code'
      ]);
      assert.deepEqual(
        codeFinding({
          [WF]: publishing({ steps: setup(block('--frozen-lockfile', '--ignore-scripts')) })
        }),
        ['publisher/token-with-code']
      );
    });

    test('the block form with --ignore-scripts only and id-token: write is id-token-with-code', () => {
      const steps = setup(block('--frozen-lockfile', '--ignore-scripts'));
      assert.ok(
        codeFinding({ [WF]: publishing({ steps, idToken: true }) }).includes(
          'publisher/id-token-with-code'
        )
      );
    });

    // One case per way a later word can switch a flag back off; each is judged by the confined-install test.
    const overrides: Record<string, string[]> = {
      '--ignore-scripts=false': [...BOTH, '--ignore-scripts=false'],
      '--no-ignore-scripts': [...BOTH, '--no-ignore-scripts'],
      '--config.ignore-scripts=false': [...BOTH, '--config.ignore-scripts=false'],
      'a bare false word after --ignore-scripts': [
        '--frozen-lockfile',
        '--ignore-pnpmfile',
        '--ignore-scripts',
        'false'
      ],
      '--ignore-pnpmfile=false': [...BOTH, '--ignore-pnpmfile=false'],
      '--no-ignore-pnpmfile': [...BOTH, '--no-ignore-pnpmfile'],
      '--config.ignore-pnpmfile=false': [...BOTH, '--config.ignore-pnpmfile=false'],
      'a bare false word after --ignore-pnpmfile': [
        '--frozen-lockfile',
        '--ignore-scripts',
        '--ignore-pnpmfile',
        'false'
      ],
      '--global-pnpmfile=…': [...BOTH, '--global-pnpmfile=./hook.cjs']
    };
    for (const [name, args] of Object.entries(overrides))
      test(`run_install override: ${name} is code`, () => {
        assert.deepEqual(codeFinding({ [WF]: publishing({ steps: setup(block(...args)) }) }), [
          'publisher/token-with-code'
        ]);
      });

    test('run_install inside a readable local action is an install with scripts', () => {
      const files = {
        [WF]: publishing({
          steps: '      - uses: ./.github/actions/prep\n      - run: npm publish\n'
        }),
        '.github/actions/prep/action.yml': `name: prep\nruns:\n  using: composite\n  steps:\n    - uses: pnpm/action-setup@${PIN}\n      with:\n        run_install: true\n`
      };
      assert.deepEqual(codeFinding(files), ['publisher/token-with-code']);
    });

    test('with id-token: write the same install is id-token-with-code', () => {
      const steps = setup('        with:\n          run_install: true\n');
      assert.ok(
        codeFinding({ [WF]: publishing({ steps, idToken: true }) }).includes(
          'publisher/id-token-with-code'
        )
      );
    });

    test('run_install false, or unset, stays allowed', () => {
      for (const inputs of ['', '        with:\n          run_install: false\n'])
        assert.deepEqual(codeFinding({ [WF]: publishing({ steps: setup(inputs) }) }), [], inputs);
    });

    const changesets = (inputs: string, extra = ''): Record<string, string> => ({
      [WF]: publishing({
        steps: `      - uses: actions/checkout@${PIN}\n      - uses: changesets/action@${PIN}\n        with:\n${inputs}${extra}`
      })
    });

    test('changesets/action used as the publish step is not an unknown action', () => {
      assert.deepEqual(codeFinding(changesets('          publish: pnpm changeset publish\n')), []);
    });

    test('changesets/action without a publish input is code beside a publish', () => {
      assert.deepEqual(
        codeFinding(
          changesets('          version: pnpm changeset version\n', '      - run: npm publish\n')
        ),
        ['publisher/token-with-code']
      );
    });

    const other = (text: string): boolean => analyzeShell({ text }).runsOther;

    test('changesets/action: only the plain changesets version command passes in version', () => {
      for (const version of [
        'changeset version',
        'pnpm changeset version',
        'pnpm exec changeset version',
        'npx changeset version'
      ])
        assert.deepEqual(
          codeFinding(
            changesets(`          publish: pnpm changeset publish\n          version: ${version}\n`)
          ),
          [],
          version
        );
    });

    test('changesets/action: a repository script or chained commands in version are code', () => {
      const scripts = {
        'package.json': JSON.stringify({ scripts: { bump: 'changeset version' } })
      };
      for (const version of [
        'pnpm run bump',
        'pnpm bump',
        'pnpm changeset version && pnpm install',
        'pnpm changeset version --snapshot',
        'echo hi',
        'pnpm changeset\\nversion'
      ])
        assert.deepEqual(
          codeFinding({
            ...changesets(
              `          publish: pnpm changeset publish\n          version: "${version}"\n`
            ),
            ...scripts
          }),
          ['publisher/token-with-code'],
          version
        );
    });

    const oidc = (steps: string): Record<string, string> => ({
      [WF]: `${PUSH}jobs:\n  release:\n    runs-on: ubuntu-latest\n    environment: npm-publish\n    permissions:\n      contents: read\n      id-token: write\n    steps:\n${steps}`
    });
    const oidcSetup = (inputs: string): Record<string, string> =>
      oidc(`      - uses: pnpm/action-setup@${PIN}\n${inputs}      - run: npm publish\n`);
    const idTokenFinding = (files: Record<string, string>): boolean =>
      errorIds(run(files)).includes('publisher/id-token-with-code');

    test('an OIDC job whose run_install installs with scripts on is id-token-with-code', () => {
      for (const inputs of [
        '        with:\n          run_install: true\n',
        block('--frozen-lockfile'),
        block('--frozen-lockfile', '--ignore-scripts'),
        block('--frozen-lockfile', '--ignore-pnpmfile')
      ])
        assert.equal(idTokenFinding(oidcSetup(inputs)), true, inputs);
    });

    test('an OIDC job whose run_install carries both ignore flags is still id-token-with-code', () => {
      assert.equal(idTokenFinding(oidcSetup(block(...BOTH))), true);
      assert.equal(idTokenFinding(oidcSetup('')), false);
      assert.equal(
        idTokenFinding(oidcSetup('        with:\n          run_install: false\n')),
        false
      );
    });

    // Every spelling that confines an install in a job that does not publish; none of them clears a publishing job.
    const FLAGS = ['--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile'];
    const confinedSpellings: Record<string, string> = {
      list: block(...FLAGS),
      'flags with =true': block('--ignore-scripts=true', '--ignore-pnpmfile=true'),
      'flags with =1': block('--ignore-scripts=1', '--ignore-pnpmfile=1'),
      'string args': `        with:\n          run_install: |\n            - args: "${FLAGS.join(' ')}"\n`,
      JSON: `        with:\n          run_install: '[{"args":["--frozen-lockfile","--ignore-scripts","--ignore-pnpmfile"]}]'\n`,
      recursive: `        with:\n          run_install: |\n            - recursive: true\n              args: [${FLAGS.join(', ')}]\n`,
      'two entries': `        with:\n          run_install: |\n            - args: [${FLAGS.join(', ')}]\n            - args: [${FLAGS.join(', ')}]\n`,
      'a real YAML list': `        with:\n          run_install:\n            - args: [${FLAGS.join(', ')}]\n`,
      'upper-case override': block(...FLAGS, '--IGNORE-SCRIPTS=false'),
      'upper-case no-': block(...FLAGS, '--NO-ignore-scripts'),
      'single-dash no-': block(...FLAGS, '-no-ignore-scripts'),
      'a filter before no-': block(...FLAGS, '--filter', '--no-ignore-scripts'),
      'a second pnpmfile': block(...FLAGS, '--pnpmfile=other.cjs')
    };
    const localAction = (base: Record<string, string>, inputs: string): Record<string, string> => ({
      ...base,
      '.github/actions/prep/action.yml': `name: prep\nruns:\n  using: composite\n  steps:\n    - uses: pnpm/action-setup@${PIN}\n${inputs.replace(/^ {4}/gm, '  ')}`
    });
    const uses = '      - uses: ./.github/actions/prep\n      - run: npm publish\n';
    const changesetsPublish = `      - uses: changesets/action@${PIN}\n        with:\n          publish: pnpm changeset publish\n`;

    for (const [name, inputs] of Object.entries(confinedSpellings))
      test(`run_install with both flags (${name}) fires beside a publish, in every kind of job`, () => {
        // An npm token job, a step and a local action.
        assert.deepEqual(codeFinding({ [WF]: publishing({ steps: setup(inputs) }) }), [
          'publisher/token-with-code'
        ]);
        assert.deepEqual(codeFinding(localAction({ [WF]: publishing({ steps: uses }) }, inputs)), [
          'publisher/token-with-code'
        ]);
        // An `id-token: write` job, a step, a local action and a changesets/action publish.
        assert.equal(idTokenFinding(oidcSetup(inputs)), true);
        assert.equal(idTokenFinding(localAction(oidc(uses), inputs)), true);
        assert.equal(
          idTokenFinding(
            oidc(`      - uses: pnpm/action-setup@${PIN}\n${inputs}${changesetsPublish}`)
          ),
          true
        );
        assert.deepEqual(
          codeFinding({
            [WF]: publishing({
              steps: `      - uses: pnpm/action-setup@${PIN}\n${inputs}${changesetsPublish}`
            })
          }),
          ['publisher/token-with-code']
        );
      });

    test('a run line and run_install agree: both flags do not clear an install beside a publish', () => {
      const files = oidc(
        '      - run: pnpm install --ignore-scripts --ignore-pnpmfile\n      - run: npm publish\n'
      );
      assert.equal(idTokenFinding(files), true);
      assert.equal(idTokenFinding(oidcSetup(block(...BOTH))), true);
      assert.deepEqual(
        codeFinding({
          [WF]: publishing({
            steps:
              '      - run: pnpm install --ignore-scripts --ignore-pnpmfile\n      - run: npm publish\n'
          })
        }),
        ['publisher/token-with-code']
      );
    });

    test('in a job that does not publish, both flags confine an install in either form', () => {
      const run_ = verdict({
        steps: stepEnv('pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile')
      });
      assert.deepEqual(run_, []);
      const action = verdict({
        steps: `      - uses: pnpm/action-setup@${PIN}\n${block(...BOTH)}${stepEnv('pnpm install --ignore-scripts --ignore-pnpmfile')}`
      });
      assert.deepEqual(action, []);
      // One flag does not confine the install the token step runs.
      assert.deepEqual(verdict({ steps: stepEnv('pnpm install --ignore-scripts') }), LEAK);
    });

    test('an OIDC job reaches the same verdict for run_install inside a local action, flags or not', () => {
      const local = (inputs: string): Record<string, string> => ({
        ...oidc('      - uses: ./.github/actions/prep\n      - run: npm publish\n'),
        '.github/actions/prep/action.yml': `name: prep\nruns:\n  using: composite\n  steps:\n    - uses: pnpm/action-setup@${PIN}\n${inputs.replace(/^ {4}/gm, '  ')}`
      });
      assert.equal(idTokenFinding(local('        with:\n          run_install: true\n')), true);
      assert.equal(idTokenFinding(local(block(...BOTH))), true);
    });

    // `changesets/action` v1 names its inputs `publish` and `version`, v2 `publish-script` and `version-script`;
    // every case below runs under both names.
    const MAJORS: Array<{ publish: string; version: string }> = [
      { publish: 'publish', version: 'version' },
      { publish: 'publish-script', version: 'version-script' }
    ];
    const releaseScripts = {
      'package.json': JSON.stringify({
        scripts: {
          'release-build': 'pnpm build && changeset publish',
          'release-node': 'node scripts/release.js',
          'release-direct': 'changeset publish'
        }
      })
    };

    test('changesets/action, either major: a plain publish command alone passes', () => {
      for (const { publish } of MAJORS)
        assert.deepEqual(
          codeFinding(changesets(`          ${publish}: pnpm changeset publish\n`)),
          [],
          publish
        );
    });

    test('changesets/action, either major: a publish script that does more than publish is token-with-code', () => {
      for (const { publish } of MAJORS)
        for (const script of ['release-build', 'release-node'])
          assert.deepEqual(
            errorIds(
              run({
                ...changesets(`          ${publish}: pnpm run ${script}\n`),
                ...releaseScripts
              })
            ).filter((id) => /token/.test(id)),
            ['publisher/token-with-code'],
            `${publish}: ${script}`
          );
    });

    test('changesets/action, either major: setting both names judges both', () => {
      assert.deepEqual(
        codeFinding({
          ...changesets(
            '          publish: pnpm changeset publish\n          publish-script: pnpm run release-build\n'
          ),
          ...releaseScripts
        }),
        ['publisher/token-with-code']
      );
    });

    test('changesets/action, either major: a version command that is not plain is token-with-code', () => {
      for (const { publish, version } of MAJORS) {
        const withVersion = (text: string): string[] =>
          codeFinding({
            ...changesets(
              `          ${publish}: pnpm changeset publish\n          ${version}: ${text}\n`
            ),
            ...releaseScripts
          });
        for (const plain of ['changeset version', 'pnpm exec changeset version'])
          assert.deepEqual(withVersion(plain), [], `${version}: ${plain}`);
        // A package manager word the matcher does not know, or another runner, is not the plain command.
        for (const bad of [
          'node scripts/version.js',
          'pnpm run release-direct',
          'pnpm dlx changeset version',
          'pnpm foo changeset version',
          'yarn changeset version',
          'npm exec changeset version'
        ])
          assert.deepEqual(withVersion(bad), ['publisher/token-with-code'], `${version}: ${bad}`);
      }
    });

    test('changesets/action, either major: in an OIDC job that installs, a publish script is id-token-with-code', () => {
      for (const { publish } of MAJORS) {
        const files = {
          ...oidc(
            `      - run: pnpm install --frozen-lockfile\n      - uses: changesets/action@${PIN}\n        with:\n          ${publish}: pnpm run release-build\n`
          ),
          ...releaseScripts
        };
        const result = run(files);
        assert.ok(errorIds(result).includes('publisher/id-token-with-code'), publish);
        assert.equal(noticeIds(result).includes('publisher/unclassified-id-token'), false, publish);
        // The same job with a bare publish command and no install passes.
        const clean = oidc(
          `      - uses: changesets/action@${PIN}\n        with:\n          ${publish}: pnpm changeset publish\n`
        );
        assert.equal(idTokenFinding(clean), false, publish);
      }
    });

    test('changesets/action, either major: run_install beside a publish script is id-token-with-code', () => {
      for (const { publish } of MAJORS) {
        const files = {
          ...oidc(
            `      - uses: pnpm/action-setup@${PIN}\n${block(...BOTH)}      - uses: changesets/action@${PIN}\n        with:\n          ${publish}: pnpm run release-build\n`
          ),
          ...releaseScripts
        };
        assert.equal(idTokenFinding(files), true, publish);
      }
    });

    test('changesets/action with no inputs beside a publish run line is code', () => {
      const steps = `      - uses: actions/checkout@${PIN}\n      - uses: changesets/action@${PIN}\n      - run: npm publish\n`;
      assert.deepEqual(codeFinding({ [WF]: publishing({ steps }) }), ['publisher/token-with-code']);
    });

    test('changesets/action: the commands it is given are judged like a run line', () => {
      const files = {
        ...changesets('          publish: pnpm run release\n'),
        'package.json': JSON.stringify({ scripts: { release: 'pnpm build && changeset publish' } })
      };
      assert.deepEqual(codeFinding(files), ['publisher/token-with-code']);
      const version = changesets(
        '          publish: pnpm changeset publish\n          version: pnpm run bump\n'
      );
      assert.deepEqual(
        codeFinding({
          ...version,
          'package.json': JSON.stringify({ scripts: { bump: 'node bump.js' } })
        }),
        ['publisher/token-with-code']
      );
      assert.deepEqual(codeFinding(changesets('          publish: pnpm changeset publish\n')), []);
    });

    test('trap is read through wrappers, quoting and substitution', () => {
      for (const text of [
        'command trap ./x EXIT',
        'time trap ./x EXIT',
        '"trap" ./x EXIT',
        "'trap' ./x EXIT",
        "trap ''./x EXIT",
        'trap ""./x EXIT',
        'trap "$(cat handler.txt)" EXIT',
        "trap 'echo '$CMD EXIT",
        'builtin trap ./x EXIT',
        '\\trap ./x EXIT',
        'trap -- ./x EXIT',
        'trap $CMD EXIT',
        'X=1 trap ./x EXIT',
        '! trap ./x EXIT'
      ])
        assert.equal(other(text), true, text);
    });

    const glued = ['(trap ./x.sh EXIT; echo hi)', "(trap './x.sh' EXIT)"];

    test('a trap glued to an opening parenthesis is read', () => {
      for (const text of glued) assert.equal(other(text), true, text);
    });

    test('a glued trap in a non-publishing token step is a reach', () => {
      for (const text of glued) assert.deepEqual(verdict({ steps: stepEnv(text) }), LEAK, text);
    });

    test('a glued trap in a token publishing job is token-with-code', () => {
      for (const trap of glued)
        assert.deepEqual(
          codeFinding({
            [WF]: publishing({
              steps: `      - run: |\n          ${trap}\n          npm publish\n`
            })
          }),
          ['publisher/token-with-code'],
          trap
        );
    });

    test('an inert trap handler stays inert', () => {
      for (const text of [
        "trap 'echo bye' EXIT",
        'trap - EXIT',
        'cleanup() { echo; }\ntrap cleanup EXIT'
      ])
        assert.equal(other(text), false, text);
    });

    test('a token publishing job with a disguised trap is token-with-code', () => {
      for (const trap of ['"trap" ./x EXIT', 'command trap ./x EXIT', "trap ''./x EXIT"])
        assert.deepEqual(
          codeFinding({
            [WF]: publishing({
              steps: `      - run: |\n          ${trap}\n          npm publish\n`
            })
          }),
          ['publisher/token-with-code'],
          trap
        );
    });

    test('anything but an exact dry-run spelling is a live publish', () => {
      for (const flags of [
        '--dry-run --no-dry-run=true',
        '--dry-run --No-dry-run',
        '--dry-run --no-dry',
        '--dry-run=true --dry-run=false'
      ])
        assert.equal(analyzeShell({ text: `npm publish ${flags}` }).livePublishes, true, flags);
      for (const flags of ['--dry-run', '--dry-run=true', '--dry-run=false --dry-run'])
        assert.equal(analyzeShell({ text: `npm publish ${flags}` }).livePublishes, false, flags);
    });

    test('a script is the publish only when every body of that name is', () => {
      const files = {
        [WF]: publishing({ steps: '      - run: pnpm -r run ship\n' }),
        'package.json': JSON.stringify({ scripts: { ship: 'changeset publish' } }),
        'packages/b/package.json': JSON.stringify({ scripts: { ship: 'node build.js' } })
      };
      assert.deepEqual(codeFinding(files), ['publisher/token-with-code']);
    });

    test('a script name with no body is not the publish', () => {
      const files = {
        [WF]: publishing({ steps: '      - run: npm run ghost\n      - run: npm publish\n' }),
        'package.json': JSON.stringify({ scripts: { other: 'changeset publish' } })
      };
      assert.deepEqual(codeFinding(files), ['publisher/token-with-code']);
    });

    test('an unknown action inside a local action is code', () => {
      const files = {
        [WF]: publishing({
          steps: '      - uses: ./.github/actions/prep\n      - run: npm publish\n'
        }),
        '.github/actions/prep/action.yml': `name: prep\nruns:\n  using: composite\n  steps:\n    - uses: example-org/build-everything@${PIN}\n`
      };
      assert.deepEqual(codeFinding(files), ['publisher/token-with-code']);
    });
  }
);
