import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';

import type { Finding } from '../src/types.ts';

import { runChecks } from '../src/engine.ts';
import { createScriptReader } from '../src/package-scripts.ts';
import { liveProfile } from './helpers/live-profile.ts';

const scratch: string[] = [];
after(() => {
  for (const path of scratch) rmSync(path, { recursive: true, force: true });
});

const WF = '.github/workflows/r.yml';

const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'selector-directories-'));
  scratch.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

const errorsOf = (files: Record<string, string>): string[] =>
  runChecks({
    root: tree(files),
    profile: liveProfile(),
    context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
  })
    .findings.filter((f: Finding) => f.file === WF && f.severity === 'error')
    .map((f) => f.ruleId)
    .sort();

const pkg = (scripts: Record<string, string>): string => JSON.stringify({ scripts });

const workflow = ({ workingDirectory, run }: { workingDirectory?: string; run: string }): string =>
  `on:
  push:
    branches: [main]
permissions: {}
jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions:
      id-token: write
    steps:
      - run: |
          ${run}
${workingDirectory === undefined ? '' : `        working-directory: ${workingDirectory}\n`}`;

/** `packages/a` publishes; `packages/b` does not; the root defines no `release`. */
const layout = ({
  workingDirectory,
  run
}: {
  workingDirectory?: string;
  run: string;
}): Record<string, string> => ({
  [WF]: workflow({ ...(workingDirectory === undefined ? {} : { workingDirectory }), run }),
  'package.json': pkg({ test: 'echo' }),
  'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
  'packages/a/package.json': pkg({ release: 'npm publish' }),
  'packages/b/package.json': pkg({ release: 'echo' })
});

void describe('a reference that selects packages is read in the directories the command names', () => {
  for (const [label, run] of [
    ['npm --ws after a cd out of the directory', 'cd ../.. && npm run release --ws'],
    ['lerna run after a cd out of the directory', 'cd ../.. && lerna run release'],
    ['pnpm --parallel after a cd to a sibling', 'cd ../b && pnpm --parallel run release'],
    ['pnpm --parallel after a cd out of the directory', 'cd ../.. && pnpm --parallel run release']
  ] as const)
    void it(`${label} finds the package the step's directory names`, () => {
      assert.deepEqual(errorsOf(layout({ workingDirectory: 'packages/a', run })), [
        'publisher/environment'
      ]);
    });

  void it('reads the working directory a job sets by default the same way', () => {
    const files = layout({ run: 'cd ../.. && npm run release --ws' });
    files[WF] =
      files[WF]?.replace(
        'permissions: {}\n',
        'permissions: {}\ndefaults:\n  run:\n    working-directory: packages/a\n'
      ) ?? '';
    assert.deepEqual(errorsOf(files), ['publisher/environment']);
  });
});

void describe('the script lookup of a reference that selects packages', () => {
  const reader = createScriptReader(
    tree({
      'package.json': pkg({ release: 'root' }),
      'packages/a/package.json': pkg({ release: 'a' }),
      'packages/b/package.json': pkg({ release: 'b' }),
      'packages/c/package.json': pkg({ release: 'c' })
    })
  );

  void it('reads the directories the command names, not the ones the check composed or added', () => {
    const { bodies } = reader.lookup({
      name: 'release',
      dirs: ['packages/c'],
      mainDirs: ['packages/a', 'packages/b'],
      wide: false,
      selects: true,
      alsoDirs: ['.']
    });
    assert.deepEqual(bodies, ['a', 'b']);
  });

  void it('reads the composed directories of a reference that selects nothing', () => {
    const { bodies } = reader.lookup({
      name: 'release',
      dirs: ['packages/c'],
      mainDirs: ['packages/a'],
      wide: false
    });
    assert.deepEqual(bodies, ['c']);
  });
});
