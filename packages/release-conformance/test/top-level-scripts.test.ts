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
const CALLER = '.github/workflows/caller.yml';
const RULE = 'publisher/possible-publish';

const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'top-level-'));
  scratch.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

const findingsOf = (files: Record<string, string>): Finding[] =>
  runChecks({
    root: tree(files),
    profile: liveProfile(),
    context: { defaultBranch: 'main', repository: 'acme/widget', today: '2030-01-01' }
  }).findings.filter((f) => f.file === WF);

const fires = (findings: Finding[]): boolean =>
  findings.some((f) => f.ruleId === RULE && f.severity === 'error');

const PUSH = 'on:\n  push:\n    branches: [main]\n';
const CALLABLE = 'on:\n  workflow_call:\n';
const JOB =
  'permissions: {}\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    permissions:\n      id-token: write\n';

const workflow = ({
  on = PUSH,
  step,
  jobExtra = ''
}: {
  on?: string;
  step: string;
  jobExtra?: string;
}): string => `${on}${JOB}${jobExtra}    steps:\n${step}`;

const pkg = (scripts: Record<string, string>): string => JSON.stringify({ scripts });

void describe('an unresolved top-level script in an id-token job', () => {
  void it('fires when the script is missing at the root', () => {
    const findings = findingsOf({
      [WF]: workflow({ step: '      - run: npm run build\n' }),
      'package.json': pkg({ test: 'echo' })
    });
    assert.ok(fires(findings));
  });

  void it('fires when the script is missing from a literal working-directory', () => {
    const findings = findingsOf({
      [WF]: workflow({
        step: '      - working-directory: apps/web\n        run: npm run build\n'
      }),
      'package.json': pkg({ build: 'echo' }),
      'apps/web/package.json': pkg({ test: 'echo' })
    });
    assert.ok(fires(findings));
  });

  void it('passes when the script is defined in a literal working-directory', () => {
    const findings = findingsOf({
      [WF]: workflow({
        step: '      - working-directory: apps/web\n        run: npm run build\n'
      }),
      'package.json': pkg({ test: 'echo' }),
      'apps/web/package.json': pkg({ build: 'echo' })
    });
    assert.ok(!fires(findings));
  });

  void it('passes when a job default working-directory holds the script', () => {
    const findings = findingsOf({
      [WF]: workflow({
        jobExtra: '    defaults:\n      run:\n        working-directory: apps/web\n',
        step: '      - run: npm run build\n'
      }),
      'package.json': pkg({ test: 'echo' }),
      'apps/web/package.json': pkg({ build: 'echo' })
    });
    assert.ok(!fires(findings));
  });

  void it('passes when a cd in the run line reaches the script', () => {
    const findings = findingsOf({
      [WF]: workflow({ step: '      - run: cd apps/web && npm run build\n' }),
      'package.json': pkg({ test: 'echo' }),
      'apps/web/package.json': pkg({ build: 'echo' })
    });
    assert.ok(!fires(findings));
  });

  void it('stays a notice when the working-directory is an expression', () => {
    const findings = findingsOf({
      [WF]: workflow({
        step: '      - working-directory: ${{ github.event.inputs.dir }}\n        run: npm run build\n'
      }),
      'package.json': pkg({ test: 'echo' })
    });
    assert.ok(!fires(findings));
    const notice = findings.find((f) => f.ruleId === 'publisher/unclassified-id-token');
    assert.ok(
      notice?.message.includes(
        'could not resolve build: the working directory is built from an expression'
      )
    );
  });

  void it('stays a notice when a job default working-directory is an expression', () => {
    const findings = findingsOf({
      [WF]: workflow({
        jobExtra:
          '    defaults:\n      run:\n        working-directory: ${{ github.event.inputs.dir }}\n',
        step: '      - run: npm run build\n'
      }),
      'package.json': pkg({ test: 'echo' })
    });
    assert.ok(!fires(findings));
  });

  void it('stays a notice when a cd names a directory built at run time', () => {
    const findings = findingsOf({
      [WF]: workflow({ step: '      - run: cd "$APP_DIR" && npm run build\n' }),
      'package.json': pkg({ test: 'echo' })
    });
    assert.ok(!fires(findings));
  });

  void it('stays a notice in a callable workflow that nothing in the repository calls', () => {
    const findings = findingsOf({
      [WF]: workflow({ on: CALLABLE, step: '      - run: npm run build\n' }),
      'package.json': pkg({ test: 'echo' })
    });
    assert.ok(!fires(findings));
    const notice = findings.find((f) => f.ruleId === 'publisher/unclassified-id-token');
    assert.ok(
      notice?.message.includes(
        'could not resolve build: a callable workflow with no same-repository caller'
      )
    );
  });

  void it('fires in a callable workflow that a workflow of the same repository calls', () => {
    const findings = findingsOf({
      [WF]: workflow({ on: CALLABLE, step: '      - run: npm run build\n' }),
      [CALLER]: `${PUSH}permissions: {}\njobs:\n  call:\n    permissions:\n      id-token: write\n    uses: ./${WF}\n`,
      'package.json': pkg({ test: 'echo' })
    });
    assert.ok(fires(findings));
  });

  void it('does not fire when the script is defined', () => {
    const findings = findingsOf({
      [WF]: workflow({ step: '      - run: npm run build\n' }),
      'package.json': pkg({ build: 'echo' })
    });
    assert.ok(!fires(findings));
  });
});
