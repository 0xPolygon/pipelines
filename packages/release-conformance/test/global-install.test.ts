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

for (const kind of ['token', 'oidc'] as const) {
  void describe(`a global install in a publishing job (${kind})`, () => {
    void it('an npm self-upgrade at an exact version and corepack enable pass', () => {
      for (const command of [
        'npm install -g npm@11.5.1',
        'npm i -g npm@11.5.1',
        'npm install --global npm@11.5.1',
        'npm i --location=global npm@11.5.1',
        'corepack enable',
        'corepack enable pnpm'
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
