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
  const root = mkdtempSync(join(tmpdir(), 'script-bodies-'));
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
const FIRES = { oidc: ['publisher/id-token-with-code'], token: ['publisher/token-with-code'] };

/** A job whose one step runs `command`, in a repository whose package.json holds `scripts`. */
const check = ({
  kind,
  command,
  scripts
}: {
  kind: 'oidc' | 'token';
  command: string;
  scripts: Record<string, string>;
}): string[] => {
  const step =
    kind === 'oidc'
      ? `      - run: ${command}\n`
      : `      - run: ${command}\n        env:\n          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}\n`;
  return errorIds(
    runChecks({
      root: tree({
        [WF]: `${kind === 'oidc' ? OIDC : TOKEN}${step}`,
        'package.json': JSON.stringify({ scripts })
      }),
      profile: liveProfile(),
      context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
    })
  );
};

for (const kind of ['oidc', 'token'] as const) {
  void describe(`a package script a publishing step calls (${kind})`, () => {
    void it('fires when the body runs other code beside the publish', () => {
      assert.deepEqual(
        check({
          kind,
          command: 'pnpm run release',
          scripts: { release: 'node build.js && changeset publish' }
        }),
        FIRES[kind]
      );
    });

    void it('fires on a global install of an unpinned npm beside the publish', () => {
      assert.deepEqual(
        check({
          kind,
          command: 'pnpm run release',
          scripts: { release: 'npm install -g npm@latest && changeset publish' }
        }),
        FIRES[kind]
      );
    });

    void it('fires when a nested script holds the install', () => {
      assert.deepEqual(
        check({
          kind,
          command: 'pnpm run release',
          scripts: {
            release: 'npm run upgrade && changeset publish',
            upgrade: 'npm install -g npm@latest'
          }
        }),
        FIRES[kind]
      );
    });

    void it('fires when the body moves the registry for a self-upgrade', () => {
      for (const body of [
        'npm install -g npm@11.5.1 --registry=https://registry.example.com && changeset publish',
        'npm_config_registry=https://registry.example.com npm install -g npm@11.5.1 && changeset publish'
      ])
        assert.deepEqual(
          check({ kind, command: 'pnpm run release', scripts: { release: body } }),
          FIRES[kind],
          body
        );
    });

    void it('fires when the script cannot be read', () => {
      assert.deepEqual(
        check({
          kind,
          command: 'pnpm run notify\n      - run: npm publish',
          scripts: { other: 'echo hi' }
        }),
        FIRES[kind]
      );
    });

    // A confined install is code in an OIDC job, as on a `run:` line, and stays allowed in a token job. The
    // token rows pin the `id-token` guard: without it the token job would fire too.
    void it('judges a confined install beside the publish by the job credential', () => {
      for (const [command, body] of [
        ['npm run release', 'npm ci --ignore-scripts && changeset publish'],
        [
          'pnpm run release',
          'pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile && changeset publish'
        ]
      ] as const)
        assert.deepEqual(
          check({ kind, command, scripts: { release: body } }),
          kind === 'oidc' ? FIRES.oidc : [],
          `${command}: ${body}`
        );
    });

    void it('passes when the body is only the publish, whichever runner calls it', () => {
      for (const command of [
        'pnpm run release',
        'pnpm release',
        'npm run release',
        'yarn release',
        'yarn run release',
        'bun run release'
      ])
        assert.deepEqual(
          check({ kind, command, scripts: { release: 'changeset publish' } }),
          [],
          command
        );
    });
  });
}
