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
  const root = mkdtempSync(join(tmpdir(), 'wrapper-scripts-'));
  scratch.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};
const ids = (result: CheckResult, severity: 'error' | 'notice'): string[] =>
  [...new Set(result.findings.filter((f) => f.severity === severity).map((f) => f.ruleId))].sort();

const HEAD =
  'on:\n  push:\n    branches: [main]\npermissions: {}\njobs:\n  publish:\n    runs-on: ubuntu-latest\n    environment: npm\n';
const OIDC = `${HEAD}    permissions:\n      id-token: write\n    steps:\n`;
const TOKEN = `${HEAD}    permissions:\n      contents: read\n    steps:\n`;

const run = ({
  kind,
  command,
  scripts
}: {
  kind: 'oidc' | 'token';
  command: string;
  scripts: Record<string, string>;
}): CheckResult => {
  const step =
    kind === 'oidc'
      ? `      - run: ${command}\n`
      : `      - run: ${command}\n        env:\n          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}\n`;
  return runChecks({
    root: tree({
      [WF]: `${kind === 'oidc' ? OIDC : TOKEN}${step}`,
      'package.json': JSON.stringify({ scripts })
    }),
    profile: liveProfile(),
    context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
  });
};

/** A job with the given step lines (already indented) and any number of package.json files. */
const runTree = ({
  kind,
  steps,
  packages
}: {
  kind: 'oidc' | 'token';
  steps: string;
  packages: Record<string, Record<string, string>>;
}): CheckResult =>
  runChecks({
    root: tree({
      [WF]: `${kind === 'oidc' ? OIDC : TOKEN}${steps}`,
      ...Object.fromEntries(
        Object.entries(packages).map(([path, scripts]) => [path, JSON.stringify({ scripts })])
      )
    }),
    profile: liveProfile(),
    context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
  });

const OIDC_FIRES = ['publisher/id-token-with-code'];
const RUNNER_ERROR = 'runner/registry-fetch-with-credential';

/** A chain of `count` scripts, each calling the next; the last holds `last`. */
const chain = ({ count, last }: { count: number; last: string }): Record<string, string> => {
  const scripts: Record<string, string> = {};
  for (let at = 0; at < count - 1; at += 1) scripts[`s${at}`] = `npm run s${at + 1}`;
  scripts[`s${count - 1}`] = last;
  return scripts;
};

void describe('a wrapper script that calls the script holding the publish', () => {
  void describe('in a job holding id-token: write', () => {
    const cases: Array<[string, Record<string, string>]> = [
      [
        'an inner script that installs and publishes',
        { release: 'npm run inner', inner: 'npm ci --ignore-scripts && changeset publish' }
      ],
      [
        'an inner script that builds and publishes',
        { release: 'npm run inner', inner: 'npm run build && changeset publish', build: 'tsc' }
      ],
      [
        'two levels of wrapper',
        {
          release: 'npm run outer',
          outer: 'npm run inner',
          inner: 'npm ci --ignore-scripts && changeset publish'
        }
      ]
    ];
    for (const [name, scripts] of cases)
      void it(`fires on ${name}`, () => {
        const result = run({ kind: 'oidc', command: 'npm run release', scripts });
        assert.deepEqual(ids(result, 'error'), OIDC_FIRES);
      });

    void it('fires, as a possible publish, when the inner script is not defined', () => {
      const result = run({
        kind: 'oidc',
        command: 'npm run release',
        scripts: { release: 'npm run inner' }
      });
      assert.deepEqual(ids(result, 'error'), ['publisher/possible-publish']);
    });

    void it('passes when the inner script is only the publish', () => {
      const passing: Array<Record<string, string>> = [
        { release: 'npm run inner', inner: 'changeset publish' },
        { release: 'npm run outer', outer: 'npm run inner', inner: 'changeset publish' }
      ];
      for (const scripts of passing)
        assert.deepEqual(
          ids(run({ kind: 'oidc', command: 'npm run release', scripts }), 'error'),
          []
        );
    });

    void it('fires on a wrapper that calls itself and holds a publish elsewhere', () => {
      const result = run({
        kind: 'oidc',
        command: 'npm run release',
        scripts: { release: 'npm run inner', inner: 'npm run release && changeset publish' }
      });
      assert.deepEqual(ids(result, 'error'), OIDC_FIRES);
    });
  });

  void describe('when the script it reaches fetches its tool from the registry', () => {
    const RUNNER_BODIES = [
      'npx changeset publish',
      'npm exec -- changeset publish',
      'pnpm dlx @changesets/cli publish'
    ];
    const SHAPES: Array<[string, string, Record<string, string>]> = [
      [
        'a changesets/action publish input',
        '      - uses: changesets/action@0123456789abcdef0123456789abcdef01234567\n        with:\n          publish: npm run release\n',
        { release: 'npm run inner' }
      ],
      [
        'a prep script beside a publish step',
        '      - run: npm run release\n      - run: npm publish\n',
        { release: 'npm run inner' }
      ],
      ['a run step', '      - run: npm run release\n', { release: 'npm run inner' }]
    ];
    for (const [shape, steps, outer] of SHAPES)
      for (const body of RUNNER_BODIES)
        void it(`is not the publish: ${shape}, inner \`${body}\``, () => {
          const result = runTree({
            kind: 'oidc',
            steps,
            packages: { 'package.json': { ...outer, inner: body } }
          });
          const errors = ids(result, 'error');
          // At least as strict as a script that holds the runner directly: both rules fire.
          assert.ok(errors.includes(RUNNER_ERROR), `${shape}: ${errors.join(',')}`);
          assert.ok(errors.includes(OIDC_FIRES[0] ?? ''), `${shape}: ${errors.join(',')}`);
        });

    void it('is found through two levels of wrapper', () => {
      const result = runTree({
        kind: 'oidc',
        steps: '      - run: npm run release\n',
        packages: {
          'package.json': { release: 'npm run outer', outer: 'npm run inner', inner: 'npx tool' }
        }
      });
      assert.ok(ids(result, 'error').includes(RUNNER_ERROR));
    });

    void it('is reported once for the script that holds it, not for the wrapper', () => {
      const result = runTree({
        kind: 'oidc',
        steps: '      - run: npm run release\n',
        packages: { 'package.json': { release: 'npm run inner', inner: 'npx tool' } }
      });
      const hits = result.findings.filter((f) => f.ruleId === RUNNER_ERROR);
      assert.equal(hits.length, 1);
      assert.match(hits[0]?.message ?? '', /package script `inner`/);
    });

    void it('is not read through a wrapper in a token job, as before', () => {
      const result = runTree({
        kind: 'token',
        steps:
          '      - run: npm run release\n        env:\n          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n',
        packages: { 'package.json': { release: 'npm run inner', inner: 'npx changeset publish' } }
      });
      assert.ok(!ids(result, 'error').includes(RUNNER_ERROR));
    });
  });

  void describe('a chain of scripts', () => {
    void it('with no publish in a cycle is a possible publish', () => {
      const cycles: Array<Record<string, string>> = [
        { release: 'npm run inner', inner: 'npm run release' },
        { release: 'npm run release' }
      ];
      for (const scripts of cycles)
        assert.deepEqual(
          ids(run({ kind: 'oidc', command: 'npm run release', scripts }), 'error'),
          ['publisher/possible-publish'],
          JSON.stringify(scripts)
        );
    });

    void it('is read to the end up to the depth cap and not past it', () => {
      const publish = 'changeset publish';
      // `release` plus seven wrappers is read exactly; a ninth script in the chain is not known to be the publish.
      const within = { release: 'npm run s0', ...chain({ count: 7, last: publish }) };
      const beyond = { release: 'npm run s0', ...chain({ count: 8, last: publish }) };
      assert.deepEqual(
        ids(run({ kind: 'oidc', command: 'npm run release', scripts: within }), 'error'),
        []
      );
      assert.deepEqual(
        ids(run({ kind: 'oidc', command: 'npm run release', scripts: beyond }), 'error'),
        ['publisher/possible-publish']
      );
    });
  });

  void describe('in a job holding an npm token', () => {
    void it('does not read a publish-only inner script as the whole publish beside another one', () => {
      const result = run({
        kind: 'token',
        command: 'npm run release',
        scripts: { release: 'npm run inner && npm publish', inner: 'changeset publish' }
      });
      assert.deepEqual(ids(result, 'error'), ['publisher/token-with-code']);
    });

    // A token job keeps its one-level reading: a wrapper is not read through, whatever the inner script holds.
    void it('keeps the verdict it had for a wrapper, whatever the inner script holds', () => {
      for (const inner of [
        'npm ci && changeset publish',
        'npm ci --ignore-scripts && changeset publish',
        'changeset publish',
        undefined
      ]) {
        const scripts: Record<string, string> =
          inner === undefined ? { release: 'npm run inner' } : { release: 'npm run inner', inner };
        assert.deepEqual(
          ids(run({ kind: 'token', command: 'npm run release', scripts }), 'error'),
          ['publisher/npm-token-unconfined'],
          String(inner)
        );
      }
    });
  });

  void describe('across many packages', () => {
    // `pnpm -r run build` reaches every package's `build`, each calling a script that calls another. Without
    // a memory of what was read the work grows as packages to the power of the chain, not with their number.
    void it('is read in time that grows with the packages, not with the chain', () => {
      const packages: Record<string, Record<string, string>> = {};
      for (let at = 0; at < 40; at += 1)
        packages[`packages/p${at}/package.json`] = {
          build: 'npm run a',
          a: 'npm run b',
          b: 'npm run c',
          c: 'tsc'
        };
      const started = performance.now();
      const result = runTree({
        kind: 'oidc',
        steps: '      - run: pnpm -r run build\n',
        packages: { 'package.json': { x: 'true' }, ...packages }
      });
      const elapsed = performance.now() - started;
      assert.ok(result.findings.length > 0);
      assert.ok(elapsed < 1000, `took ${Math.round(elapsed)} ms`);
    });
  });
});

void describe('a chain of publish-only scripts, read once per script and depth', () => {
  const PIN = '0000000000000000000000000000000000000000';
  const publishStep = (command: string, kind: 'oidc' | 'token' = 'oidc'): string =>
    `      - uses: changesets/action@${PIN}\n        with:\n          publish: ${command}\n${
      kind === 'oidc' ? '' : '        env:\n          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n'
    }`;
  /** `s0` calls `s1` and so on to a last script that only publishes; `wrap` calls `s0`. */
  const publishChain = (count: number): Record<string, string> => ({
    ...chain({ count, last: 'npm publish' }),
    wrap: 'npm run s0'
  });
  const errors = (steps: string, scripts: Record<string, string>): string[] =>
    ids(runTree({ kind: 'oidc', steps, packages: { 'package.json': scripts } }), 'error');

  void it('is the publish down to the depth the check reads, and code beyond it', () => {
    assert.deepEqual(errors(publishStep('npm run s0'), publishChain(8)), []);
    assert.deepEqual(errors(publishStep('npm run s0'), publishChain(9)), []);
    assert.deepEqual(errors(publishStep('npm run s0'), publishChain(10)), OIDC_FIRES);
    assert.deepEqual(errors(publishStep('npm run s0'), publishChain(11)), OIDC_FIRES);
  });

  void it('is judged at the depth it is reached at, whichever step reads it first', () => {
    // Reached through a wrapper the same chain is one script deeper than when it is run directly.
    for (const steps of [
      publishStep('npm run s0') + publishStep('npm run wrap'),
      publishStep('npm run wrap') + publishStep('npm run s0')
    ])
      assert.deepEqual(errors(steps, publishChain(9)), OIDC_FIRES);
    assert.deepEqual(
      errors(publishStep('npm run s0') + publishStep('npm run wrap'), publishChain(8)),
      []
    );
  });

  void it('is judged for the package it runs in when two packages share a script name', () => {
    const inPackage = (dir: string, kind: 'oidc' | 'token'): string =>
      `      - run: npm run release\n        working-directory: ${dir}\n${
        kind === 'oidc' ? '' : '        env:\n          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n'
      }`;
    for (const kind of ['oidc', 'token'] as const)
      for (const steps of [
        inPackage('packages/a', kind) + inPackage('packages/b', kind),
        inPackage('packages/b', kind) + inPackage('packages/a', kind)
      ])
        assert.deepEqual(
          ids(
            runTree({
              kind,
              steps,
              packages: {
                'package.json': {},
                'packages/a/package.json': { release: 'npm publish' },
                'packages/b/package.json': { release: 'npm install && npm publish' }
              }
            }),
            'error'
          ),
          kind === 'oidc' ? OIDC_FIRES : ['publisher/token-with-code']
        );
  });
});
