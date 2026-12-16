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

const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'filter-resolution-'));
  scratch.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

const findingsOf = (files: Record<string, string>, file = WF): Finding[] =>
  runChecks({
    root: tree(files),
    profile: liveProfile(),
    context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
  }).findings.filter((f) => f.file === file);

const fires = (findings: Finding[]): boolean =>
  findings.some((f) => f.ruleId === RULE && f.severity === 'error');

const JOB = `on:
  push:
    branches: [main]
permissions: {}
jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions:
      id-token: write
    steps:
`;

const workflow = (run: string): string => `${JOB}      - run: ${run}\n`;

const pkg = ({ name, scripts }: { name?: string; scripts: Record<string, string> }): string =>
  JSON.stringify({ ...(name === undefined ? {} : { name }), scripts });

const WORKSPACE = "packages:\n  - 'apps/*'\n  - 'libs/**'\n";

/**
 * A workspace whose root script `ship` runs `command`; `apps/web` (web-app) and `libs/deep/ui` define
 * `bundle`, `apps/api` (api-app) does not. The name `bundle` is not a build, test or lint step, so a
 * missing one is judged rather than skipped as a hook-style lookup.
 */
const layout = (command: string): Record<string, string> => ({
  [WF]: workflow('pnpm ship'),
  'pnpm-workspace.yaml': WORKSPACE,
  'package.json': pkg({ name: 'root', scripts: { ship: command } }),
  'apps/web/package.json': pkg({ name: 'web-app', scripts: { bundle: 'tsc -b' } }),
  'apps/api/package.json': pkg({ name: 'api-app', scripts: { test: 'echo' } }),
  'libs/deep/ui/package.json': pkg({ name: '@acme/ui', scripts: { bundle: 'tsc -b' } })
});

void describe('pnpm filters resolve against the workspace before a script is called missing', () => {
  for (const [label, command] of [
    ['a package name', 'pnpm --filter web-app bundle'],
    ['-F with a name', 'pnpm -F web-app bundle'],
    ['--filter=name', 'pnpm --filter=web-app bundle'],
    ['a quoted name', 'pnpm --filter "web-app" run bundle'],
    ['a path', 'pnpm --filter ./apps/web bundle'],
    ['a braced path', 'pnpm --filter "{./apps/web}" bundle'],
    ['a name glob', 'pnpm --filter "web-*" bundle'],
    ['a scoped name glob', 'pnpm --filter "@acme/*" bundle'],
    ['a path glob', 'pnpm --filter "./apps/w*" bundle'],
    ['a recursive path glob', 'pnpm --filter "./libs/**" bundle'],
    ['two selectors', 'pnpm --filter api-app --filter web-app bundle']
  ] as const) {
    void it(`passes with ${label}`, () => {
      assert.ok(!fires(findingsOf(layout(command))));
    });
  }

  void it('fires when the filter matches no package and no package defines the script', () => {
    assert.ok(fires(findingsOf(layout('pnpm --filter missing-app nowhere'))));
  });

  void it('reads every package when the filter matches none, so a publish behind it is not hidden', () => {
    assert.ok(!fires(findingsOf(layout('pnpm --filter missing-app bundle'))));
  });

  void it('fires when the picked package lacks the script', () => {
    // `web-app` and `@acme/ui` define `bundle`, but the filter names `api-app`, which does not.
    assert.ok(fires(findingsOf(layout('pnpm --filter api-app bundle'))));
  });

  void it('fires when a path filter picks no package', () => {
    assert.ok(fires(findingsOf(layout('pnpm --filter ./apps/none nowhere'))));
  });

  void it('resolves -r to every workspace package that defines the script', () => {
    assert.ok(!fires(findingsOf(layout('pnpm -r run bundle'))));
    assert.ok(!fires(findingsOf(layout('pnpm -r --if-present run bundle'))));
    assert.ok(!fires(findingsOf(layout('pnpm --recursive bundle'))));
  });

  void it('fires when no workspace package defines the script that -r runs', () => {
    assert.ok(fires(findingsOf(layout('pnpm -r run release'))));
  });

  void it('does not count the workspace root as a package for -r', () => {
    const files = layout('pnpm -r run ship');
    assert.ok(fires(findingsOf(files)));
  });

  void it('does not read a root script that fans out with -r as calling itself', () => {
    // The root `bundle` runs `pnpm -r run bundle`, which runs the packages' `bundle`, not the root's again.
    const files = layout('pnpm bundle');
    files['package.json'] = pkg({
      name: 'root',
      scripts: { ship: 'pnpm bundle', bundle: 'pnpm -r --if-present run bundle' }
    });
    assert.ok(!fires(findingsOf(files)));
  });

  void it('stays a notice for a bare word behind a filter built from an expression at the top level', () => {
    const findings = findingsOf({
      ...layout('echo'),
      // A bare word may be a package binary, so it is never judged absent; the selector is named.
      [WF]: workflow('pnpm --filter "${{ inputs.package }}" nowhere')
    });
    assert.ok(!fires(findings));
    const notice = findings.find((f) => f.ruleId === 'publisher/unclassified-id-token');
    assert.ok(
      notice?.message.includes(
        'could not resolve nowhere: --filter ${{ inputs.package }} is not resolved exactly'
      )
    );
  });

  void it('stays a notice for a filter that walks the dependency graph', () => {
    const findings = findingsOf({
      ...layout('echo'),
      [WF]: workflow('pnpm --filter "...web-app" bundle')
    });
    assert.ok(!fires(findings));
  });

  void it('reads a nested script in the package the filter picked', () => {
    const files = layout('pnpm --filter web-app bundle');
    files['apps/web/package.json'] = pkg({
      name: 'web-app',
      scripts: { bundle: 'pnpm assemble && vite build', assemble: 'tsc --noEmit' }
    });
    assert.ok(!fires(findingsOf(files)));
    // `assemble` exists only in `api-app`, which the filter did not pick.
    files['apps/web/package.json'] = pkg({
      name: 'web-app',
      scripts: { bundle: 'pnpm assemble && vite build' }
    });
    files['apps/api/package.json'] = pkg({ name: 'api-app', scripts: { assemble: 'tsc' } });
    assert.ok(fires(findingsOf(files)));
  });

  void it('uses the workspace globs of package.json when there is no pnpm-workspace.yaml', () => {
    const files = layout('pnpm --filter web-app bundle');
    delete files['pnpm-workspace.yaml'];
    files['package.json'] = JSON.stringify({
      name: 'root',
      workspaces: ['apps/*'],
      scripts: { ship: 'pnpm --filter web-app bundle' }
    });
    assert.ok(!fires(findingsOf(files)));
    files['package.json'] = JSON.stringify({
      name: 'root',
      workspaces: ['apps/*'],
      scripts: { ship: 'pnpm --filter missing-app nowhere' }
    });
    assert.ok(fires(findingsOf(files)));
  });

  void it('does not fire for a monorepo laid out like a real examples workspace', () => {
    const pages = `name: GitHub Pages

on:
  push:
    branches: [master]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

jobs:
  build:
    runs-on: ubuntu-latest

    steps:
      - name: Checkout
        uses: actions/checkout@0000000000000000000000000000000000000000 # v4

      - name: Build React example
        run: pnpm build:example
        env:
          GITHUB_PAGES: 'true'

      - name: Build Wagmi example
        run: pnpm build:wagmi-example
        env:
          GITHUB_PAGES: 'true'

      - name: Stage Pages artifact
        run: |
          mkdir -p pages/react-example
          cp -R examples/react/dist/. pages/react-example/
`;
    const findings = findingsOf(
      {
        '.github/workflows/pages.yml': pages,
        'pnpm-workspace.yaml':
          "packages:\n  - 'packages/*'\n  - 'examples/*'\n  - 'examples/helpers/*'\n\nallowBuilds:\n  esbuild: true\n",
        'package.json': pkg({
          name: 'sdk-workspace',
          scripts: {
            build: 'pnpm -r --if-present run build',
            test: 'pnpm run test:release && pnpm -r --if-present run test',
            'dev:example': 'pnpm --filter react-example dev',
            'build:example': 'pnpm --filter react-example build',
            'build:wagmi-example': 'pnpm --filter wagmi-example build'
          }
        }),
        'packages/core/package.json': pkg({
          name: '@acme/core',
          scripts: { build: 'pnpm clean && tsc -b', clean: 'rm -rf dist' }
        }),
        'examples/react/package.json': pkg({
          name: 'react-example',
          scripts: { build: 'tsc -b && vite build', dev: 'vite' }
        }),
        'examples/wagmi/package.json': pkg({
          name: 'wagmi-example',
          scripts: { build: 'tsc -b && vite build' }
        }),
        'examples/helpers/worker/package.json': pkg({
          name: 'worker-example',
          scripts: { build: 'pnpm typecheck && wrangler deploy --dry-run', typecheck: 'tsc' }
        })
      },
      '.github/workflows/pages.yml'
    );
    assert.ok(!fires(findings));
  });

  void it('leaves a token job and a job with no credential as they were', () => {
    const files = layout('pnpm --filter missing-app bundle');
    const tokenJob = `on:
  push:
    branches: [main]
permissions: {}
jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions: {}
    steps:
      - run: pnpm ship
`;
    assert.ok(!fires(findingsOf({ ...files, [WF]: tokenJob })));
  });
});
