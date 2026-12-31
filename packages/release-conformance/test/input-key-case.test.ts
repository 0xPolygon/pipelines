import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';

import type { CheckResult, Finding } from '../src/types.ts';

import { runChecks } from '../src/engine.ts';
import { liveProfile } from './helpers/live-profile.ts';

// GitHub hands an input to its action as INPUT_<NAME> in upper case, so `Registry-URL` and `registry-url`
// name one input. Every `with:` key the check reads is compared without regard to case.

const scratch: string[] = [];
after(() => {
  for (const path of scratch) rmSync(path, { recursive: true, force: true });
});

const WF = '.github/workflows/r.yml';
const PIN = '0000000000000000000000000000000000000000';
const SETUP_NODE = `actions/setup-node@${PIN} # v4`;

const check = (files: Record<string, string>): CheckResult => {
  const root = mkdtempSync(join(tmpdir(), 'input-case-'));
  scratch.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return runChecks({
    root,
    profile: liveProfile(),
    context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
  });
};
const errorIds = (files: Record<string, string>): string[] =>
  [
    ...new Set(
      check(files)
        .findings.filter((f: Finding) => f.severity === 'error')
        .map((f) => f.ruleId)
    )
  ].sort();

const HEAD =
  'on:\n  push:\n    branches: [main]\npermissions: {}\njobs:\n  publish:\n    runs-on: ubuntu-latest\n';
const OIDC = `${HEAD}    environment: npm\n    permissions:\n      id-token: write\n    steps:\n`;
const TOKEN_NO_ENVIRONMENT = `${HEAD}    permissions:\n      contents: read\n    steps:\n`;
const PUBLISH = '      - run: npm publish\n';
const UPGRADE = '      - run: npm install -g npm@11.5.1\n';
const input = (key: string, value: string): string => `        with:\n          ${key}: ${value}\n`;

/** Every spelling of one input name that differs only in case. */
const spellings = (name: string): string[] => [
  name,
  name.toUpperCase(),
  name.replace(/(^|[-_])(\w)/g, (_, a: string, b: string) => a + b.toUpperCase())
];

void describe('registry-url of actions/setup-node is read in any case', () => {
  const FIRES = ['publisher/id-token-with-code'];
  for (const key of spellings('registry-url')) {
    void it(`another host fires the self-upgrade: ${key}`, () => {
      const steps = `      - uses: ${SETUP_NODE}\n${input(key, 'https://registry.example.com')}${UPGRADE}${PUBLISH}`;
      assert.deepEqual(errorIds({ [WF]: OIDC + steps }), FIRES);
    });
    void it(`another host in a local composite action fires the self-upgrade: ${key}`, () => {
      const action = `runs:\n  using: composite\n  steps:\n    - uses: ${SETUP_NODE}\n      with:\n        ${key}: https://registry.example.com\n`;
      assert.deepEqual(
        errorIds({
          [WF]: `${OIDC}      - uses: ./.github/actions/reg\n${UPGRADE}${PUBLISH}`,
          '.github/actions/reg/action.yml': action
        }),
        FIRES
      );
    });
    void it(`the npm registry passes the self-upgrade: ${key}`, () => {
      const steps = `      - uses: ${SETUP_NODE}\n${input(key, 'https://registry.npmjs.org')}${UPGRADE}${PUBLISH}`;
      assert.deepEqual(errorIds({ [WF]: OIDC + steps }), []);
    });
  }
});

void describe('run_install of pnpm/action-setup is read in any case', () => {
  for (const key of spellings('run_install')) {
    void it(`an install beside a publish fires: ${key}`, () => {
      const steps = `      - uses: pnpm/action-setup@${PIN}\n${input(key, 'true')}${PUBLISH}`;
      assert.deepEqual(errorIds({ [WF]: OIDC + steps }), ['publisher/id-token-with-code']);
    });
    void it(`false is no install: ${key}`, () => {
      const steps = `      - uses: pnpm/action-setup@${PIN}\n${input(key, 'false')}${PUBLISH}`;
      assert.deepEqual(errorIds({ [WF]: OIDC + steps }), []);
    });
  }
});

void describe('the publish and version inputs of changesets/action are read in any case', () => {
  // Without a `publish` input the step is not a publisher, so the job below would raise no finding at all.
  const job = (inputs: string): string =>
    `${TOKEN_NO_ENVIRONMENT}      - uses: changesets/action@${PIN}\n        env:\n          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}\n        with:\n${inputs}`;
  for (const name of ['publish', 'publish-script'])
    for (const key of spellings(name))
      void it(`${key} makes the step a publisher`, () => {
        assert.deepEqual(errorIds({ [WF]: job(`          ${key}: pnpm changeset publish\n`) }), [
          'publisher/environment'
        ]);
      });
  for (const name of ['version', 'version-script'])
    for (const key of spellings(name))
      void it(`${key} that runs repository code fires beside a publish`, () => {
        assert.deepEqual(
          errorIds({
            [WF]: job(
              `          publish: pnpm changeset publish\n          ${key}: node scripts/version.js\n`
            )
          }),
          ['publisher/environment', 'publisher/token-with-code']
        );
      });
});

void describe('the cache inputs of the setup action are read in any case', () => {
  const pre = `${OIDC}      - uses: actions/setup-node@v5\n`;
  for (const key of spellings('cache'))
    void it(`a cache input fires with the default cache off: ${key}`, () => {
      const steps = `${pre}        with:\n          package-manager-cache: 'false'\n          ${key}: npm\n${PUBLISH}`;
      assert.deepEqual(errorIds({ [WF]: steps }), ['publisher/no-cache']);
    });
  for (const key of spellings('package-manager-cache'))
    void it(`false turns the default cache off: ${key}`, () => {
      assert.deepEqual(errorIds({ [WF]: `${pre}${input(key, "'false'")}${PUBLISH}` }), []);
    });
  void it('the default cache fires without it', () => {
    assert.deepEqual(errorIds({ [WF]: `${pre}${PUBLISH}` }), ['publisher/no-cache']);
  });
});

void describe('the checkout inputs are read in any case', () => {
  const UNRESOLVED = 'publisher/possible-publish';
  const reason = (files: Record<string, string>): string =>
    check(files)
      .findings.map((f) => /could not resolve [^;.]*/.exec(f.message)?.[0])
      .find((m) => m !== undefined) ?? '';
  for (const key of spellings('repository'))
    void it(`a checkout of another repository is not this repository's tree: ${key}`, () => {
      assert.match(
        reason({
          [WF]: `${OIDC}      - uses: actions/checkout@${PIN}\n        with:\n          ${key}: acme/docs\n      - run: npm run build\n`,
          'package.json': JSON.stringify({ scripts: { test: 'echo' } })
        }),
        /^could not resolve build: the job checks out another repository/
      );
    });
  const flow = ({
    repository,
    path
  }: {
    repository: string;
    path: string;
  }): Record<string, string> => ({
    [WF]: `${OIDC}      - uses: actions/checkout@${PIN}\n      - uses: actions/checkout@${PIN}\n        with:\n          ${repository}: acme/docs\n          ${path}: docs\n      - run: cd docs && npm run build\n`,
    'package.json': JSON.stringify({ scripts: { test: 'echo' } })
  });
  void it('a checkout of another repository is the same wherever its keys are capitalised', () => {
    assert.deepEqual(
      errorIds(flow({ repository: 'Repository', path: 'Path' })),
      errorIds(flow({ repository: 'repository', path: 'path' }))
    );
    assert.ok(!errorIds(flow({ repository: 'Repository', path: 'Path' })).includes(UNRESOLVED));
  });
});

void describe('claude_args of the pinned claude-code-action is read in any case', () => {
  const PINNED = 'anthropics/claude-code-action@4845bacbb38b3c4b15d948f035349786f678e068';
  const job = (key: string): string =>
    `${HEAD}    permissions:\n      contents: read\n    env:\n      TOK: \${{ secrets.DEPLOY }}\n    steps:\n      - uses: ${PINNED}\n        with:\n          ${key}: '--disallowedTools "Bash(npx a)"'\n`;
  for (const key of spellings('claude_args'))
    void it(`a deny list is not a use of a runner: ${key}`, () => {
      assert.deepEqual(errorIds({ [WF]: job(key) }), []);
    });
  void it('another input name gets no exception', () => {
    assert.deepEqual(errorIds({ [WF]: job('claude_args_extra') }), [
      'runner/registry-fetch-with-credential'
    ]);
  });
});

void describe('the input that carries the npm token is matched to its reference in any case', () => {
  const LEAK = ['publisher/npm-token-unconfined'];
  const files = ({
    key,
    reference
  }: {
    key: string;
    reference: string;
  }): Record<string, string> => ({
    [WF]: `${TOKEN_NO_ENVIRONMENT}      - uses: ./.github/actions/setup\n        with:\n          ${key}: \${{ secrets.NPM_TOKEN }}\n`,
    '.github/actions/setup/action.yml': `runs:\n  using: composite\n  steps:\n    - shell: bash\n      run: echo "NODE_AUTH_TOKEN=\${{ inputs.${reference} }}" >> "$GITHUB_ENV"\n`
  });
  void it('the same case in key and reference fires', () => {
    assert.deepEqual(errorIds(files({ key: 'npm-token', reference: 'npm-token' })), LEAK);
  });
  void it('a mixed-case key fires', () => {
    assert.deepEqual(errorIds(files({ key: 'NPM-Token', reference: 'npm-token' })), LEAK);
  });
  void it('a mixed-case reference fires', () => {
    assert.deepEqual(errorIds(files({ key: 'npm-token', reference: 'NPM-TOKEN' })), LEAK);
  });
  void it('an unrelated input name still does not fire', () => {
    assert.deepEqual(errorIds(files({ key: 'npm-token', reference: 'other' })), []);
  });
});
