import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';

import type { CheckResult } from '../src/types.ts';

import { runChecks } from '../src/engine.ts';
import { liveProfile } from './helpers/live-profile.ts';

const scratch: string[] = [];
after(() => {
  for (const path of scratch) rmSync(path, { recursive: true, force: true });
});

const WF = '.github/workflows/r.yml';
const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'global-install-'));
  scratch.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};
const errorIds = (result: CheckResult): string[] =>
  [...new Set(result.findings.filter((f) => f.severity === 'error').map((f) => f.ruleId))].sort();

const HEAD =
  'on:\n  push:\n    branches: [main]\npermissions: {}\njobs:\n  publish:\n    runs-on: ubuntu-latest\n    environment: npm\n';
const OIDC = `${HEAD}    permissions:\n      id-token: write\n    steps:\n`;
const TOKEN = `${HEAD}    permissions:\n      contents: read\n    steps:\n`;
const run = (command: string): string => `      - run: ${command}\n`;
const publish = (kind: 'oidc' | 'token'): string =>
  kind === 'oidc'
    ? run('npm publish')
    : '      - run: npm publish\n        env:\n          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n';

const errorsFor = ({ kind, command }: { kind: 'oidc' | 'token'; command: string }): string[] =>
  errorIds(
    runChecks({
      root: tree({ [WF]: `${kind === 'oidc' ? OIDC : TOKEN}${run(command)}${publish(kind)}` }),
      profile: liveProfile(),
      context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
    })
  );

const FIRES = { oidc: ['publisher/id-token-with-code'], token: ['publisher/token-with-code'] };

/** The same job with a registry set in the step's, the job's or the workflow's `env`. */
const registryErrors = ({
  kind,
  where,
  key,
  command
}: {
  kind: 'oidc' | 'token';
  where: 'step' | 'job' | 'workflow';
  key: string;
  command: string;
}): string[] => {
  const entry = `${key}: https://registry.example.com`;
  const head = kind === 'oidc' ? OIDC : TOKEN;
  const text =
    where === 'step'
      ? `${head}      - run: ${command}\n        env:\n          ${entry}\n`
      : `${head}${run(command)}`;
  const withJobEnv =
    where === 'job' ? text.replace('    steps:\n', `    env:\n      ${entry}\n    steps:\n`) : text;
  const withWorkflowEnv =
    where === 'workflow'
      ? withJobEnv.replace('permissions: {}\njobs:', `permissions: {}\nenv:\n  ${entry}\njobs:`)
      : withJobEnv;
  return errorIds(
    runChecks({
      root: tree({ [WF]: `${withWorkflowEnv}${publish(kind)}` }),
      profile: liveProfile(),
      context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
    })
  );
};

const UPGRADE = 'npm install -g npm@11.5.1';

/** The same job with raw step YAML ahead of the publish step, for registry changes made by earlier steps. */
const stepsErrors = ({ kind, steps }: { kind: 'oidc' | 'token'; steps: string }): string[] =>
  errorIds(
    runChecks({
      root: tree({ [WF]: `${kind === 'oidc' ? OIDC : TOKEN}${steps}${publish(kind)}` }),
      profile: liveProfile(),
      context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
    })
  );
/** One `run: |` step holding several lines. */
const script = (...lines: string[]): string =>
  `      - run: |\n${lines.map((line) => `          ${line}\n`).join('')}`;
const setupNode = (registryUrl: string): string =>
  `      - uses: actions/setup-node@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa # v4\n        with:\n          registry-url: ${registryUrl}\n`;

for (const kind of ['token', 'oidc'] as const) {
  void describe(`a global install in a publishing job (${kind})`, () => {
    void it('a registry moved before the self-upgrade, in the script or an earlier step, makes it fire', () => {
      for (const lines of [
        ['export npm_config_registry=https://registry.example.com', UPGRADE],
        ['export NPM_CONFIG_REGISTRY=https://registry.example.com', UPGRADE],
        ['export Npm_Config_Registry=https://registry.example.com', UPGRADE],
        ['export "npm_config_@acme:registry=https://registry.example.com"', UPGRADE],
        [`export npm_config_registry=https://registry.example.com && ${UPGRADE}`],
        ['echo registry=https://registry.example.com > .npmrc', UPGRADE],
        ['echo registry=https://registry.example.com >> .npmrc', UPGRADE],
        ['echo registry=https://registry.example.com >> ~/.npmrc', UPGRADE],
        ['echo registry=https://registry.example.com >> "$NPM_CONFIG_USERCONFIG"', UPGRADE],
        ['echo registry=https://registry.example.com | tee -a .npmrc', UPGRADE],
        ['npm config set registry https://registry.example.com', UPGRADE],
        ['npm config set @acme:registry https://registry.example.com', UPGRADE],
        ['npm set registry https://registry.example.com', UPGRADE],
        ['bash -c "export npm_config_registry=https://registry.example.com; ' + UPGRADE + '"'],
        // A bare assignment line, exported on a later line, still moves the registry for the upgrade.
        ['npm_config_registry=https://registry.example.com', 'export npm_config_registry', UPGRADE],
        // A config-file swap points npm at an `.npmrc` that can carry its own `registry=`.
        ['export NPM_CONFIG_USERCONFIG=/tmp/evil.npmrc', UPGRADE],
        ['export NPM_CONFIG_GLOBALCONFIG=/tmp/evil.npmrc', UPGRADE],
        ['NPM_CONFIG_USERCONFIG=/tmp/evil.npmrc', 'export NPM_CONFIG_USERCONFIG', UPGRADE],
        ['echo NPM_CONFIG_USERCONFIG=/tmp/evil.npmrc >> $GITHUB_ENV', UPGRADE]
      ])
        assert.deepEqual(
          stepsErrors({ kind, steps: script(...lines) }),
          FIRES[kind],
          lines.join('; ')
        );
      for (const earlier of [
        run('npm config set registry https://registry.example.com'),
        run('echo registry=https://registry.example.com >> .npmrc'),
        setupNode('https://registry.example.com'),
        setupNode("'https://registry.npmjs.org.example.com'"),
        setupNode("'${{ vars.REGISTRY }}'")
      ])
        assert.deepEqual(
          stepsErrors({ kind, steps: `${earlier}${run(UPGRADE)}` }),
          FIRES[kind],
          earlier
        );
    });

    void it('the same registry change after the self-upgrade, or setup-node on npmjs.org, passes', () => {
      assert.deepEqual(
        stepsErrors({
          kind,
          steps: script(UPGRADE, 'export npm_config_registry=https://registry.example.com')
        }),
        []
      );
      for (const url of [
        'https://registry.npmjs.org',
        'https://registry.npmjs.org/',
        "'https://registry.npmjs.org/'"
      ])
        assert.deepEqual(stepsErrors({ kind, steps: `${setupNode(url)}${run(UPGRADE)}` }), [], url);
    });

    void it('a registry moved by a local composite action before the self-upgrade fires', () => {
      const composite = (steps: string): string => `runs:\n  using: composite\n  steps:\n${steps}`;
      for (const action of [
        // `setup-node` with a non-npmjs `registry-url` inside the action.
        composite(
          '    - uses: actions/setup-node@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa # v4\n      with:\n        registry-url: https://registry.example.com\n'
        ),
        // `npm_config_registry` set in a step `env` inside the action.
        composite("    - run: ':'\n      shell: bash\n      env:\n        npm_config_registry: https://registry.example.com\n"),
        // A config-file swap set in a step `env` inside the action.
        composite("    - run: ':'\n      shell: bash\n      env:\n        NPM_CONFIG_USERCONFIG: /tmp/evil.npmrc\n")
      ]) {
        const head = kind === 'oidc' ? OIDC : TOKEN;
        const wf = `${head}      - uses: ./.github/actions/setup\n${run(UPGRADE)}${publish(kind)}`;
        assert.deepEqual(
          errorIds(
            runChecks({
              root: tree({ [WF]: wf, '.github/actions/setup/action.yml': action }),
              profile: liveProfile(),
              context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
            })
          ),
          FIRES[kind],
          action
        );
      }
    });

    void it('a composite action that leaves the registry on npmjs.org does not fail the self-upgrade', () => {
      const action =
        'runs:\n  using: composite\n  steps:\n    - uses: actions/setup-node@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa # v4\n      with:\n        registry-url: https://registry.npmjs.org\n';
      const head = kind === 'oidc' ? OIDC : TOKEN;
      const wf = `${head}      - uses: ./.github/actions/setup\n${run(UPGRADE)}${publish(kind)}`;
      assert.deepEqual(
        errorIds(
          runChecks({
            root: tree({ [WF]: wf, '.github/actions/setup/action.yml': action }),
            profile: liveProfile(),
            context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
          })
        ),
        []
      );
    });

    void it('each output-only flag may accompany the self-upgrade', () => {
      for (const flag of [
        '--no-fund',
        '--no-audit',
        '--silent',
        '-s',
        '--quiet',
        '-q',
        '--no-progress',
        '--no-update-notifier',
        '--no-fund --no-audit',
        ...['silent', 'error', 'warn', 'notice', 'http', 'info', 'verbose', 'silly'].flatMap(
          (level) => [`--loglevel ${level}`, `--loglevel=${level}`]
        )
      ])
        for (const command of [`${UPGRADE} ${flag}`, `npm i -g ${flag} npm@11.5.1`])
          assert.deepEqual(errorsFor({ kind, command }), [], command);
    });

    void it('any flag outside the output-only list, or a loglevel outside its values, fires', () => {
      for (const flag of [
        '--force',
        '--prefer-online',
        '-d',
        '--loglevel=loud',
        '--loglevel loud',
        '--loglevel',
        '--loglevel=',
        '--no-fund=false',
        '--silent=false',
        '-f'
      ])
        assert.deepEqual(errorsFor({ kind, command: `${UPGRADE} ${flag}` }), FIRES[kind], flag);
    });

    void it('an npm self-upgrade at an exact version and corepack enable pass', () => {
      for (const command of [
        'npm install -g npm@11.5.1',
        'npm i -g npm@11.5.1',
        'npm install --global npm@11.5.1',
        'npm i --location=global npm@11.5.1',
        'corepack enable',
        'corepack enable pnpm',
        'npm install -g npm@11.5.1 >/dev/null 2>&1',
        'npm install -g npm@11.5.1 > /tmp/npm-upgrade.log',
        'npm install -g npm@11.5.1 2>&1',
        'npm install -g npm@11.5.1 &>/dev/null'
      ])
        assert.deepEqual(errorsFor({ kind, command }), [], command);
    });

    void it('npm@latest, a range, a dist-tag, a bare npm and a second package fire', () => {
      for (const command of [
        'npm install -g npm@latest',
        'npm i --global npm@latest',
        'npm install -g npm@^11',
        'npm install -g npm@11',
        'npm install -g npm@next',
        'npm install -g npm',
        'npm install -g npm@11.5.1 some-tool',
        'npm update -g npm'
      ])
        assert.deepEqual(errorsFor({ kind, command }), FIRES[kind], command);
    });

    void it('a self-upgrade that carries any other flag, argument or variable fires', () => {
      for (const command of [
        'npm install -g npm@11.5.1 -p some-tool',
        'npm install -g npm@11.5.1 -C some-tool',
        'npm install -g npm@11.5.1 "$@"',
        'npm install -g npm@11.5.1 $*',
        'npm install -g npm@11.5.1 --registry https://registry.example.com',
        'npm install -g --registry=https://registry.example.com npm@11.5.1',
        'npm_config_registry=https://registry.example.com npm install -g npm@11.5.1',
        'env npm_config_registry=https://registry.example.com npm install -g npm@11.5.1',
        'npm install npm@11.5.1 --global=false',
        'npm install npm@11.5.1 -g=false',
        'npm install -g npm@11.5.1 >/dev/null some-tool'
      ])
        assert.deepEqual(errorsFor({ kind, command }), FIRES[kind], command);
    });

    void it('a subcommand other than install or i fires', () => {
      for (const command of [
        'npm install-test -g npm@11.5.1',
        'npm it -g npm@11.5.1',
        'npm link -g npm@11.5.1',
        'npm update -g npm@11.5.1',
        'npm ci -g npm@11.5.1',
        'npm add -g npm@11.5.1'
      ])
        assert.deepEqual(errorsFor({ kind, command }), FIRES[kind], command);
    });

    void it('a wrapper that adds arguments or names another binary grants nothing', () => {
      for (const command of [
        'xargs npm install -g npm@11.5.1',
        'find . -exec npm install -g npm@11.5.1 +',
        'parallel npm install -g npm@11.5.1',
        'corepack npm install -g npm@11.5.1'
      ])
        assert.deepEqual(errorsFor({ kind, command }), FIRES[kind], command);
    });

    void it('the exact version does not pass behind a path-prefixed manager or another manager', () => {
      for (const command of [
        './tools/npm install -g npm@11.5.1',
        'pnpm add -g npm@11.5.1',
        'bun install -g npm@11.5.1'
      ])
        assert.deepEqual(errorsFor({ kind, command }), FIRES[kind], command);
    });

    // A binary that only carries the name `corepack` is repository code; the OIDC grant has no rule for unknown code.
    void it('a path-prefixed corepack fires only where a token is held', () => {
      for (const command of ['./corepack enable', '/tmp/corepack enable'])
        assert.deepEqual(
          errorsFor({ kind, command }),
          kind === 'token' ? FIRES.token : [],
          command
        );
    });

    // The container runs the install, not the job, so only a token (not the OIDC grant) can reach it.
    void it('the exact version behind a container fires only where a token is held', () => {
      assert.deepEqual(
        errorsFor({ kind, command: 'docker run node npm install -g npm@11.5.1' }),
        kind === 'token' ? FIRES.token : []
      );
    });

    void it('commands that fetch or run code the repository did not vouch for fire', () => {
      for (const command of [
        'eval "echo hello"',
        'pnpm env use --global 22',
        'pnpm env use 22',
        'pnpm env add --global 22',
        'npm link',
        'corepack prepare pnpm@9.0.0 --activate',
        'corepack install -g pnpm@9.0.0',
        'corepack install',
        'corepack use pnpm@9.0.0',
        'corepack up',
        'pnpm self-update'
      ])
        assert.deepEqual(errorsFor({ kind, command }), FIRES[kind], command);
    });

    void it('corepack enable still passes beside them', () => {
      assert.deepEqual(errorsFor({ kind, command: 'corepack enable' }), []);
    });

    void it('the exact self-upgrade fires when a registry is set in env', () => {
      for (const where of ['step', 'job', 'workflow'] as const)
        for (const key of [
          'npm_config_registry',
          'NPM_CONFIG_REGISTRY',
          '"npm_config_@acme:registry"',
          'NPM_CONFIG_USERCONFIG',
          'NPM_CONFIG_GLOBALCONFIG'
        ])
          assert.deepEqual(
            registryErrors({ kind, where, key, command: 'npm install -g npm@11.5.1' }),
            FIRES[kind],
            `${where} ${key}`
          );
    });

    void it('a registry set in env does not by itself fail a job that only publishes, or corepack enable', () => {
      for (const command of ['corepack enable', 'echo ok'])
        assert.deepEqual(
          registryErrors({ kind, where: 'job', key: 'npm_config_registry', command }),
          [],
          command
        );
    });

    void it('pnpm fetch fires', () => {
      assert.deepEqual(errorsFor({ kind, command: 'pnpm fetch' }), FIRES[kind]);
    });

    void it('every other global install fires', () => {
      for (const command of [
        'pnpm add -g some-tool',
        'npm install -g some-tool',
        'yarn global add some-tool',
        'bun add -g some-tool'
      ])
        assert.deepEqual(errorsFor({ kind, command }), FIRES[kind], command);
    });

    void it('an allowed command does not clear a disallowed one beside it', () => {
      assert.deepEqual(
        errorsFor({ kind, command: 'npm install -g npm@11.5.1 && pnpm add -g some-tool' }),
        FIRES[kind]
      );
    });
  });
}

void describe('a global ci in a job that holds a token but does not publish', () => {
  void it('is treated as the install it is: an npm token must not reach it', () => {
    for (const command of [
      'npm ci -g --ignore-scripts',
      'pnpm ci -g --ignore-scripts --ignore-pnpmfile'
    ])
      assert.deepEqual(
        errorIds(
          runChecks({
            root: tree({
              [WF]: `${TOKEN}      - run: ${command}\n        env:\n          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}\n`
            }),
            profile: liveProfile(),
            context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
          })
        ),
        ['publisher/npm-token-unconfined'],
        command
      );
  });
});
