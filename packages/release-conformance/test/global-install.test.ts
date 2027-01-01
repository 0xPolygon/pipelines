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
        // A plain assignment becomes a move once the variable is exported, in either order.
        ['npm_config_registry=https://registry.example.com', 'export npm_config_registry', UPGRADE],
        ['NPM_CONFIG_REGISTRY=https://registry.example.com', 'export NPM_CONFIG_REGISTRY', UPGRADE],
        ['Npm_Config_Registry=https://registry.example.com', 'export npm_config_registry', UPGRADE],
        ['export npm_config_registry', 'npm_config_registry=https://registry.example.com', UPGRADE],
        [
          'npm_config_registry="https://registry.example.com"',
          'export "npm_config_registry"',
          UPGRADE
        ],
        [
          'npm_config_registry=https://registry.example.com',
          'declare -x npm_config_registry',
          UPGRADE
        ],
        [
          'npm_config_registry=https://registry.example.com',
          'declare -gx npm_config_registry',
          UPGRADE
        ],
        [
          'npm_config_registry=https://registry.example.com',
          'typeset -x npm_config_registry',
          UPGRADE
        ],
        ['set -a', 'npm_config_registry=https://registry.example.com', UPGRADE],
        ['set -o allexport', 'npm_config_registry=https://registry.example.com', UPGRADE],
        ['set -ea', 'npm_config_registry=https://registry.example.com', UPGRADE],
        [
          'npm_config_registry=https://registry.example.com; export npm_config_registry; ' + UPGRADE
        ],
        // The npm user and global config files hold the registry, so swapping one moves it.
        ['export NPM_CONFIG_USERCONFIG=./other.npmrc', UPGRADE],
        ['export NPM_CONFIG_GLOBALCONFIG=./other.npmrc', UPGRADE],
        ['export npm_config_userconfig=./other.npmrc', UPGRADE],
        ['export Npm_Config_GlobalConfig="$RUNNER_TEMP/other.npmrc"', UPGRADE],
        ['NPM_CONFIG_USERCONFIG=./other.npmrc', 'export NPM_CONFIG_USERCONFIG', UPGRADE],
        ['NPM_CONFIG_GLOBALCONFIG=./other.npmrc', 'export NPM_CONFIG_GLOBALCONFIG', UPGRADE],
        ['npm_config_userconfig=./other.npmrc', 'declare -x npm_config_userconfig', UPGRADE],
        ['set -a', 'NPM_CONFIG_GLOBALCONFIG=./other.npmrc', UPGRADE],
        ['echo "NPM_CONFIG_USERCONFIG=./other.npmrc" >> "$GITHUB_ENV"', UPGRADE]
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

    // The check does not follow how text reaches npm, so any mention of the registry, an `.npmrc` or an npm
    // config variable in the job fires, wherever it sits and whether or not it is exported, commented or after.
    void it('any registry, npmrc or npm config text in the job fires the self-upgrade', () => {
      for (const lines of [
        ['npm_config_registry=https://registry.example.com', UPGRADE],
        ['NPM_CONFIG_USERCONFIG=./other.npmrc', UPGRADE],
        ['set -a', 'set +a', 'npm_config_registry=https://registry.example.com', UPGRADE],
        [UPGRADE, 'npm_config_registry=https://registry.example.com', 'export npm_config_registry'],
        [UPGRADE, 'export NPM_CONFIG_USERCONFIG=./other.npmrc'],
        ['# the registry stays as it is', UPGRADE],
        [UPGRADE, '# npmrc is untouched'],
        ['echo "NPM_CONFIG_USERCONFIG=./other.npmrc" >> "$GITHUB_ENV"', UPGRADE],
        ['export NPM_CONFIG_USERCONFIG=./other.npmrc', UPGRADE],
        ['export NPM_CONFIG_GLOBALCONFIG=./other.npmrc', UPGRADE],
        ['npm config set Registry https://registry.example.com', UPGRADE],
        ['export NPM_CONFIG_PROVENANCE=true', UPGRADE]
      ])
        assert.deepEqual(
          stepsErrors({ kind, steps: script(...lines) }),
          FIRES[kind],
          lines.join('; ')
        );
    });

    void it('a registry in a step, job or workflow env, as key or value, fires the self-upgrade', () => {
      for (const entry of [
        'npm_config_registry: https://registry.example.com',
        'NPM_CONFIG_USERCONFIG: ./x',
        'NPM_CONFIG_GLOBALCONFIG: ./x',
        'SETTING: registry.example.com',
        'SETTING: ./.npmrc'
      ])
        for (const where of ['step', 'job', 'workflow'] as const) {
          const head = kind === 'oidc' ? OIDC : TOKEN;
          const text =
            where === 'step'
              ? `${head}      - run: ${UPGRADE}\n        env:\n          ${entry}\n`
              : `${head}${run(UPGRADE)}`;
          const withJob =
            where === 'job'
              ? text.replace('    steps:\n', `    env:\n      ${entry}\n    steps:\n`)
              : text;
          const full =
            where === 'workflow'
              ? withJob.replace(
                  'permissions: {}\njobs:',
                  `permissions: {}\nenv:\n  ${entry}\njobs:`
                )
              : withJob;
          assert.deepEqual(
            errorIds(
              runChecks({
                root: tree({ [WF]: `${full}${publish(kind)}` }),
                profile: liveProfile(),
                context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
              })
            ),
            FIRES[kind],
            `${where} ${entry}`
          );
        }
    });

    void it('a job with no such text passes the exact self-upgrade', () => {
      for (const lines of [
        [UPGRADE],
        ['set -o pipefail', 'export OTHER=1', UPGRADE],
        ['corepack enable', UPGRADE]
      ])
        assert.deepEqual(stepsErrors({ kind, steps: script(...lines) }), [], lines.join('; '));
    });

    void it('the finding names the blocked self-upgrade and the fix', () => {
      const result = runChecks({
        root: tree({
          [WF]: `${kind === 'oidc' ? OIDC : TOKEN}${run('npm install -g npm@latest')}${publish(kind)}`
        }),
        profile: liveProfile(),
        context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
      });
      const message = result.findings.find((f) => f.severity === 'error')?.message ?? '';
      assert.match(message, /It judged `npm install -g npm@latest`/);
      assert.match(message, /npm install -g npm@<x\.y\.z>/);
      assert.match(message, /registry unchanged/);
      assert.match(message, /shared release workflow/);
    });

    // A local composite action the job uses, at any depth, is read like the job's own steps.
    void it('registry text in a local composite action, however deep, fires the self-upgrade', () => {
      const action = (step: string): string =>
        `runs:\n  using: composite\n  steps:\n    - ${step}\n      shell: bash\n`;
      const setup = (url: string): string =>
        `runs:\n  using: composite\n  steps:\n    - uses: actions/setup-node@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa # v4\n      with:\n        registry-url: ${url}\n`;
      const used = '      - uses: ./.github/actions/reg\n';
      const head = kind === 'oidc' ? OIDC : TOKEN;
      const reg = (text: string): Record<string, string> => ({
        '.github/actions/reg/action.yml': text
      });
      const cases: { steps: string; files: Record<string, string> }[] = [
        {
          steps: `${used}${run(UPGRADE)}`,
          files: reg(action('run: export NPM_CONFIG_USERCONFIG=./x'))
        },
        {
          steps: `${used}${run(UPGRADE)}`,
          files: reg(
            action(
              'run: npm_config_registry=https://registry.example.com; export npm_config_registry'
            )
          )
        },
        {
          steps: used,
          files: reg(action(`run: ${UPGRADE}\n      env:\n        NPM_CONFIG_GLOBALCONFIG: ./x`))
        },
        {
          steps: used,
          files: reg(
            action(`run: ${UPGRADE}\n      env:\n        SETTING: https://registry.example.com`)
          )
        },
        // setup-node with another registry-url inside a composite, ahead of the self-upgrade or beside it.
        { steps: `${used}${run(UPGRADE)}`, files: reg(setup('https://registry.example.com')) },
        { steps: `${used}${run(UPGRADE)}`, files: reg(setup("'${{ vars.REGISTRY }}'")) },
        {
          steps: `${run(UPGRADE)}${used}`,
          files: reg(setup('https://registry.example.com'))
        },
        // env npm_config_registry on a composite step, with the upgrade in the workflow.
        {
          steps: `${used}${run(UPGRADE)}`,
          files: reg(
            action(
              'run: echo hi\n      env:\n        npm_config_registry: https://registry.example.com'
            )
          )
        },
        // a composite that uses another local composite that holds the text
        {
          steps: `${used}${run(UPGRADE)}`,
          files: {
            ...reg(`runs:\n  using: composite\n  steps:\n    - uses: ./.github/actions/inner\n`),
            '.github/actions/inner/action.yml': setup('https://registry.example.com')
          }
        }
      ];
      for (const { steps, files } of cases)
        assert.deepEqual(
          errorIds(
            runChecks({
              root: tree({ [WF]: `${head}${steps}${publish(kind)}`, ...files }),
              profile: liveProfile(),
              context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
            })
            // A second level of local action is also reported as unreadable, which is a separate finding.
          ).filter((id) => id !== 'publisher/unreadable-local-action'),
          FIRES[kind],
          JSON.stringify(files)
        );
    });

    // A chain of local composite actions is read for registry text down to eight actions; a deeper chain is
    // taken to hold some. The unreadable-action finding that every nested composite raises can be waived,
    // the one for the self-upgrade cannot.
    void it('a chain of more than eight local composite actions fires the self-upgrade', () => {
      const chain = (length: number): Record<string, string> =>
        Object.fromEntries(
          Array.from({ length }, (_, index) => [
            `.github/actions/a${index + 1}/action.yml`,
            index + 1 < length
              ? `runs:\n  using: composite\n  steps:\n    - uses: ./.github/actions/a${index + 2}\n`
              : 'runs:\n  using: composite\n  steps:\n    - run: echo hi\n      shell: bash\n'
          ])
        );
      const fired = (length: number): string[] =>
        errorIds(
          runChecks({
            root: tree({
              [WF]: `${kind === 'oidc' ? OIDC : TOKEN}      - uses: ./.github/actions/a1\n${run(UPGRADE)}${publish(kind)}`,
              ...chain(length)
            }),
            profile: liveProfile(),
            context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
          })
        ).filter((id) => id !== 'publisher/unreadable-local-action');
      assert.deepEqual(fired(8), []);
      assert.deepEqual(fired(9), FIRES[kind]);
      assert.deepEqual(fired(12), FIRES[kind]);
    });

    void it('the setup action named in any case still moves the registry', () => {
      for (const uses of ['Actions/Setup-Node', 'ACTIONS/SETUP-NODE', 'actions/Setup-Node'])
        assert.deepEqual(
          stepsErrors({
            kind,
            steps: `      - uses: ${uses}@v4\n        with:\n          registry-url: https://registry.example.com\n${run(UPGRADE)}`
          }),
          FIRES[kind],
          uses
        );
    });

    void it('corepack behind a wrapper does not keep the allowance of the self-upgrade', () => {
      for (const command of [
        'sudo corepack npm install -g npm@11.5.1',
        'env corepack npm install -g npm@11.5.1',
        'time corepack npm install -g npm@11.5.1'
      ])
        assert.deepEqual(errorsFor({ kind, command }), FIRES[kind], command);
    });

    void it('a second global flag fires', () => {
      for (const command of [
        'npm install -g -g npm@11.5.1',
        'npm install -g --global npm@11.5.1',
        'npm install --location=global -g npm@11.5.1'
      ])
        assert.deepEqual(errorsFor({ kind, command }), FIRES[kind], command);
    });

    void it('text naming a user or global npm config file fires the self-upgrade', () => {
      for (const lines of [
        ['npm config set userconfig ./config', UPGRADE],
        ['npm config set globalconfig ./config', UPGRADE],
        ['echo userconfig', UPGRADE],
        ['echo globalconfig', UPGRADE]
      ])
        assert.deepEqual(
          stepsErrors({ kind, steps: script(...lines) }),
          FIRES[kind],
          lines.join('; ')
        );
    });

    void it('sudo, env and time around a registry change give the verdict of the bare command', () => {
      const moves = [
        'npm config set registry https://registry.example.com',
        'echo registry=https://registry.example.com | tee -a .npmrc'
      ];
      const wrappers: ((command: string) => string)[] = [
        (command) => command,
        (command) => `sudo ${command}`,
        (command) => `env ${command}`,
        (command) => `time ${command}`,
        (command) => `sudo env ${command}`
      ];
      for (const move of moves) {
        for (const wrap of wrappers) {
          // The wrapper goes on the command that changes the registry; for the piped form, on `tee`.
          const wrapped = move.includes('|')
            ? move.replace('| tee', `| ${wrap('tee')}`)
            : wrap(move);
          assert.deepEqual(
            stepsErrors({ kind, steps: script(wrapped, UPGRADE) }),
            FIRES[kind],
            wrapped
          );
        }
      }
      // A change that is not a registry change is judged the same bare and wrapped.
      const bare = stepsErrors({ kind, steps: script('npm config set fund false', UPGRADE) });
      for (const wrap of wrappers)
        assert.deepEqual(
          stepsErrors({ kind, steps: script(wrap('npm config set fund false'), UPGRADE) }),
          bare,
          wrap('npm config set fund false')
        );
    });

    void it('a clean local composite action, or setup-node on npmjs.org in one, keeps the self-upgrade passing', () => {
      const head = kind === 'oidc' ? OIDC : TOKEN;
      const used = '      - uses: ./.github/actions/reg\n';
      for (const text of [
        'runs:\n  using: composite\n  steps:\n    - run: echo hi\n      shell: bash\n',
        'runs:\n  using: composite\n  steps:\n    - uses: actions/setup-node@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa # v4\n      with:\n        registry-url: https://registry.npmjs.org/\n'
      ])
        assert.deepEqual(
          errorIds(
            runChecks({
              root: tree({
                [WF]: `${head}${used}${run(UPGRADE)}${publish(kind)}`,
                '.github/actions/reg/action.yml': text
              }),
              profile: liveProfile(),
              context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
            })
          ),
          [],
          text
        );
    });

    void it('setup-node on npmjs.org passes the exact self-upgrade, in both spellings', () => {
      for (const url of [
        'https://registry.npmjs.org',
        'https://registry.npmjs.org/',
        "'https://registry.npmjs.org/'"
      ])
        assert.deepEqual(stepsErrors({ kind, steps: `${setupNode(url)}${run(UPGRADE)}` }), [], url);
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
        'npm install -g npm@11.5.1 --userconfig ./other.npmrc',
        'npm install -g npm@11.5.1 --userconfig=./other.npmrc',
        'npm install -g npm@11.5.1 --globalconfig ./other.npmrc',
        'npm install -g --globalconfig=./other.npmrc npm@11.5.1',
        'npm --userconfig ./other.npmrc install -g npm@11.5.1',
        'NPM_CONFIG_USERCONFIG=./other.npmrc npm install -g npm@11.5.1',
        'NPM_CONFIG_GLOBALCONFIG=./other.npmrc npm install -g npm@11.5.1',
        'env npm_config_userconfig=./other.npmrc npm install -g npm@11.5.1',
        'env NPM_CONFIG_GLOBALCONFIG=./other.npmrc npm install -g npm@11.5.1',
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
          'NPM_CONFIG_GLOBALCONFIG',
          'npm_config_userconfig',
          'npm_config_globalconfig'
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

    // The self-upgrade is judged the same wherever it is written: a `changesets/action` input, in the job or
    // in a local composite action, gets the registry-text test a `run:` line gets.
    void it('the exact self-upgrade in a changesets/action input is judged by the job registry text', () => {
      const action = (input: string, command: string): string =>
        `      - uses: changesets/action@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa # v1\n        env:\n          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}\n        with:\n          ${input}: ${command}\n`;
      const withRegistry = (text: string): string =>
        text.replace(
          '    steps:\n',
          '    env:\n      NPM_CONFIG_REGISTRY: https://registry.example.com\n    steps:\n'
        );
      const head = kind === 'oidc' ? OIDC : TOKEN;
      const check = (files: Record<string, string>): string[] =>
        errorIds(
          runChecks({
            root: tree(files),
            profile: liveProfile(),
            context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
          })
        );
      const chained = `${UPGRADE} && pnpm changeset publish`;
      for (const input of ['publish', 'publish-script'])
        assert.deepEqual(
          check({ [WF]: withRegistry(`${head}${action(input, chained)}`) }),
          FIRES[kind],
          `${input} with registry text`
        );
      // The same step inside a local composite action the job uses.
      const composite = `runs:\n  using: composite\n  steps:\n    - uses: changesets/action@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa # v1\n      with:\n        publish: ${chained}\n`;
      assert.deepEqual(
        check({
          [WF]: withRegistry(`${head}      - uses: ./.github/actions/rel\n${publish(kind)}`),
          '.github/actions/rel/action.yml': composite
        }),
        FIRES[kind],
        'composite with registry text'
      );
      // Registry text held by the composite itself reaches its own changesets step.
      assert.deepEqual(
        check({
          [WF]: `${head}      - uses: ./.github/actions/rel\n${publish(kind)}`,
          '.github/actions/rel/action.yml': composite.replace(
            'steps:\n',
            'steps:\n    - run: echo hi\n      env:\n        npm_config_registry: https://registry.example.com\n'
          )
        }),
        FIRES[kind],
        'composite step env registry'
      );
      // Without registry text the same self-upgrade passes, and a plain publish is unchanged by registry text.
      assert.deepEqual(
        check({ [WF]: `${head}${action('publish', chained)}` }),
        [],
        'clean changesets/action self-upgrade'
      );
      assert.deepEqual(
        check({
          [WF]: `${head}      - uses: ./.github/actions/rel\n${publish(kind)}`,
          '.github/actions/rel/action.yml': composite.replace(UPGRADE + ' && ', '')
        }),
        [],
        'clean composite self-upgrade or plain publish'
      );
      assert.deepEqual(
        check({ [WF]: withRegistry(`${head}${action('publish', 'pnpm changeset publish')}`) }),
        [],
        'plain publish with registry text'
      );
    });

    void it('the finding names a self-upgrade blocked inside a changesets/action input', () => {
      const text = `${kind === 'oidc' ? OIDC : TOKEN}      - uses: changesets/action@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa # v1\n        env:\n          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}\n          NPM_CONFIG_REGISTRY: https://registry.example.com\n        with:\n          publish: ${UPGRADE} && pnpm changeset publish\n`;
      const result = runChecks({
        root: tree({ [WF]: text }),
        profile: liveProfile(),
        context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
      });
      const message = result.findings.find((f) => f.severity === 'error')?.message ?? '';
      assert.match(message, /It judged `npm install -g npm@11\.5\.1`/);
    });

    // A package script a `run:` line calls is read like the `run:` line: the exact self-upgrade in its body is
    // code once the job holds registry text.
    void it('the exact self-upgrade in a package script body is judged by the job registry text', () => {
      const releaseStep =
        kind === 'oidc'
          ? run('pnpm run release')
          : '      - run: pnpm run release\n        env:\n          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n';
      const manifest = (body: string): string => JSON.stringify({ scripts: { release: body } });
      const withRegistry = (text: string): string =>
        text.replace(
          '    steps:\n',
          '    env:\n      NPM_CONFIG_REGISTRY: https://registry.example.com\n    steps:\n'
        );
      const head = kind === 'oidc' ? OIDC : TOKEN;
      const check = (text: string, body: string): CheckResult =>
        runChecks({
          root: tree({ [WF]: text, 'package.json': manifest(body) }),
          profile: liveProfile(),
          context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
        });
      const body = `${UPGRADE} && changeset publish`;
      const fired = check(withRegistry(`${head}${releaseStep}`), body);
      assert.deepEqual(errorIds(fired), FIRES[kind], 'script body with registry text');
      const message = fired.findings.find((f) => f.severity === 'error')?.message ?? '';
      assert.match(message, /It judged `npm install -g npm@11\.5\.1`/);
      assert.deepEqual(
        errorIds(check(`${head}${releaseStep}`, body)),
        [],
        'script body without registry text'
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
