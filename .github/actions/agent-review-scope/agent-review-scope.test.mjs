import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { describe, it } from 'node:test';

import { git as scopeGit, main } from './agent-review-scope.mjs';

// The copy and the settings file that this repository commits, read from the
// working tree so the tests below check the real files.
const REPOSITORY_ROOT = join(import.meta.dirname, '..', '..', '..');
const COMMITTED_COPY = join(REPOSITORY_ROOT, '.github', 'agent-review');
const committed = (path) => readFileSync(join(REPOSITORY_ROOT, path), 'utf8');

const NONE =
  'No file that agents interpret changed in this pull request. The agent review has nothing to do.';
const MANIFEST =
  "The agent review's content does not match its manifest, so it is not used. This is a defect in the repository of the shared workflow, not in this pull request.";
const SETTINGS =
  '.daystrom/agent-review.json cannot be read as the settings of the agent review: it must be an object whose key "add" is a list of patterns.';

const DEFAULT_SET = {
  set: 1,
  files: ['AGENTS.md', 'BYLAWS.md', 'CLAUDE.md', 'judgment-calls.md', 'rulings.md'],
  directories: ['.claude/agents', '.claude/commands'],
  skillDirectories: true,
  linkedFiles: true,
  exceptStamped: true
};

// Each test builds a git repository, which takes about a second here.
const check = (name, fn) => it(name, { timeout: 30000 }, fn);

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const git = (dir, ...args) =>
  execFileSync(
    'git',
    [
      '-C',
      dir,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
    }
  ).trim();

const put = (dir, files) => {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) {
      rmSync(full);
    } else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
  git(dir, 'add', '-A');
};

// A repository with a base commit and a head commit; a null content in
// "head" deletes the file.
const makeRepo = ({ base, head }) => {
  const dir = mkdtempSync(join(tmpdir(), 'scope-repo-'));
  git(dir, 'init', '-q', '-b', 'main');
  put(dir, { 'README.txt': 'x\n', ...base });
  git(dir, 'commit', '-q', '-m', 'base');
  const baseSha = git(dir, 'rev-parse', 'HEAD');
  put(dir, head);
  git(dir, 'commit', '-q', '-m', 'head');
  return { dir, baseSha, headSha: git(dir, 'rev-parse', 'HEAD') };
};

const makeCopy = ({ reviewText = 'the questions\n' } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'scope-copy-'));
  const defaults = JSON.stringify(DEFAULT_SET, null, 2) + '\n';
  writeFileSync(join(dir, 'review.md'), reviewText);
  writeFileSync(join(dir, 'default-set.json'), defaults);
  writeFileSync(
    join(dir, 'source.json'),
    JSON.stringify(
      {
        daystrom: '1.0.0',
        files: { 'default-set.json': sha256(defaults), 'review.md': sha256(reviewText) }
      },
      null,
      2
    ) + '\n'
  );
  return dir;
};

const run = ({ repo, copy = makeCopy() }) => {
  const outDir = mkdtempSync(join(tmpdir(), 'scope-out-'));
  const lines = [];
  const outputs = {};
  const code = main({
    env: {
      REPOSITORY_DIR: repo.dir,
      COPY_DIR: copy,
      BASE_SHA: repo.baseSha,
      HEAD_SHA: repo.headSha,
      OUTPUT_DIR: outDir
    },
    log: (line) => lines.push(line),
    setOutput: (name, value) => {
      outputs[name] = value;
    }
  });
  return { code, outputs, out: lines.join('\n'), outDir };
};

const listOf = (result) => readFileSync(result.outputs.list, 'utf8').split('\n').filter(Boolean);

// A lock that records, for each path, the hash of the content it is given.
const lock = (contents) =>
  JSON.stringify({
    lock: 1,
    daystrom: '1.0.0',
    runners: ['claude'],
    layers: {
      core: {
        files: Object.fromEntries(Object.entries(contents).map(([f, text]) => [f, sha256(text)])),
        skills: {}
      }
    }
  });

// Runs fn with some environment variables set, and restores them after.
const withEnv = (vars, fn) => {
  const saved = Object.fromEntries(Object.keys(vars).map((name) => [name, process.env[name]]));
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
};

describe('agent review scope', () => {
  check('counts nothing for a change to an ordinary source file, and writes no file', () => {
    const repo = makeRepo({ base: { 'src/a.ts': 'a\n' }, head: { 'src/a.ts': 'b\n' } });
    const result = run({ repo });
    assert.equal(result.code, 0);
    assert.equal(result.outputs.changed, '0');
    assert.equal(result.out, NONE);
    assert.equal(existsSync(join(result.outDir, 'list.txt')), false);
    assert.equal(existsSync(join(result.outDir, 'change.diff')), false);
  });

  describe('each way into the set', () => {
    check('a file with a default name, in a subdirectory', () => {
      const repo = makeRepo({
        base: { 'docs/BYLAWS.md': 'a\n' },
        head: { 'docs/BYLAWS.md': 'b\n' }
      });
      const result = run({ repo });
      assert.equal(result.outputs.changed, '1');
      assert.deepEqual(listOf(result), ['docs/BYLAWS.md']);
    });

    check('a file under a default directory', () => {
      const repo = makeRepo({
        base: { '.claude/agents/a.txt': 'a\n' },
        head: { '.claude/agents/a.txt': 'b\n', 'claude/agents/b.txt': 'b\n' }
      });
      const result = run({ repo });
      assert.equal(result.outputs.changed, '1');
      assert.deepEqual(listOf(result), ['.claude/agents/a.txt']);
    });

    check('a file under a directory that holds SKILL.md', () => {
      const repo = makeRepo({
        base: { 'skills/s/SKILL.md': 'skill\n', 'skills/s/data.txt': 'a\n' },
        head: { 'skills/s/data.txt': 'b\n' }
      });
      const result = run({ repo });
      assert.equal(result.outputs.changed, '1');
      assert.deepEqual(listOf(result), ['skills/s/data.txt']);
    });

    check('every file of a skill directory that the head deletes', () => {
      const repo = makeRepo({
        base: { 'skills/s/SKILL.md': 'skill\n', 'skills/s/data.txt': 'a\n' },
        head: { 'skills/s/SKILL.md': null, 'skills/s/data.txt': null }
      });
      const result = run({ repo });
      assert.equal(result.outputs.changed, '2');
      assert.deepEqual(listOf(result), ['skills/s/SKILL.md', 'skills/s/data.txt']);
    });

    check('a path that a pattern added at the head matches', () => {
      const repo = makeRepo({
        base: { 'config/x.yml': 'a\n' },
        head: {
          '.daystrom/agent-review.json': JSON.stringify({ add: ['config/**'] }),
          'config/x.yml': 'b\n'
        }
      });
      const result = run({ repo });
      assert.equal(result.outputs.changed, '2');
      assert.deepEqual(listOf(result), ['.daystrom/agent-review.json', 'config/x.yml']);
    });

    check('a path that a pattern matches that the head removed and the base holds', () => {
      const repo = makeRepo({
        base: {
          '.daystrom/agent-review.json': JSON.stringify({ add: ['config/**'] }),
          'config/x.yml': 'a\n'
        },
        head: {
          '.daystrom/agent-review.json': JSON.stringify({ add: [] }),
          'config/x.yml': 'b\n'
        }
      });
      const result = run({ repo });
      assert.equal(result.outputs.changed, '2');
      assert.deepEqual(listOf(result), ['.daystrom/agent-review.json', 'config/x.yml']);
    });

    check('a pattern star stays in one directory and a double star crosses directories', () => {
      const repo = makeRepo({
        base: {
          '.daystrom/agent-review.json': JSON.stringify({ add: ['a/*.sh', 'b/**/*.cfg'] }),
          'a/x.sh': '1\n',
          'a/deep/y.sh': '1\n',
          'b/deep/er/z.cfg': '1\n',
          'b/top.cfg': '1\n'
        },
        head: {
          'a/x.sh': '2\n',
          'a/deep/y.sh': '2\n',
          'b/deep/er/z.cfg': '2\n',
          'b/top.cfg': '2\n'
        }
      });
      const result = run({ repo });
      assert.deepEqual(listOf(result), ['a/x.sh', 'b/deep/er/z.cfg', 'b/top.cfg']);
    });
  });

  check(
    'counts a change that happened on the head side only, not what the base moved on to',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'scope-repo-'));
      git(dir, 'init', '-q', '-b', 'main');
      put(dir, { 'BYLAWS.md': 'a\n', 'src/a.ts': 'a\n' });
      git(dir, 'commit', '-q', '-m', 'root');
      git(dir, 'checkout', '-q', '-b', 'feature');
      put(dir, { 'src/a.ts': 'b\n' });
      git(dir, 'commit', '-q', '-m', 'feature');
      const headSha = git(dir, 'rev-parse', 'HEAD');
      git(dir, 'checkout', '-q', 'main');
      put(dir, { 'BYLAWS.md': 'b\n' });
      git(dir, 'commit', '-q', '-m', 'main moves on');
      const result = run({ repo: { dir, baseSha: git(dir, 'rev-parse', 'HEAD'), headSha } });
      assert.equal(result.outputs.changed, '0');
    }
  );

  describe('the lock of the Kit', () => {
    const dir = '.claude/skills/kit-skill';
    const lockPath = '.daystrom/kit/lock.json';

    check(
      'does not count a stamped file changed with its hash, lists the lock and a neighbour',
      () => {
        const repo = makeRepo({
          base: {
            [lockPath]: lock({ [`${dir}/SKILL.md`]: 'a\n', [`${dir}/ref.md`]: 'a\n' }),
            [`${dir}/SKILL.md`]: 'a\n',
            [`${dir}/ref.md`]: 'a\n',
            [`${dir}/own.md`]: 'a\n'
          },
          head: {
            [lockPath]: lock({ [`${dir}/SKILL.md`]: 'b\n', [`${dir}/ref.md`]: 'b\n' }),
            [`${dir}/SKILL.md`]: 'b\n',
            [`${dir}/ref.md`]: 'b\n',
            [`${dir}/own.md`]: 'b\n'
          }
        });
        const result = run({ repo });
        assert.equal(result.outputs.changed, '2');
        assert.deepEqual(listOf(result), [`${dir}/own.md`, lockPath]);
      }
    );

    check('counts a stamped file edited while the lock keeps its old hash', () => {
      const repo = makeRepo({
        base: {
          [lockPath]: lock({ [`${dir}/SKILL.md`]: 'a\n', [`${dir}/ref.md`]: 'a\n' }),
          [`${dir}/SKILL.md`]: 'a\n',
          [`${dir}/ref.md`]: 'a\n'
        },
        head: { [`${dir}/SKILL.md`]: 'edited\n' }
      });
      const result = run({ repo });
      assert.equal(result.outputs.changed, '1');
      assert.deepEqual(listOf(result), [`${dir}/SKILL.md`]);
    });

    check('counts a lock entry that the base does not have', () => {
      const repo = makeRepo({
        base: { [lockPath]: lock({ 'other.md': 'a\n' }), 'AGENTS.md': 'old\n' },
        head: {
          [lockPath]: lock({ 'other.md': 'a\n', 'AGENTS.md': 'new\n' }),
          'AGENTS.md': 'new\n'
        }
      });
      const result = run({ repo });
      assert.equal(result.outputs.changed, '2');
      assert.deepEqual(listOf(result), [lockPath, 'AGENTS.md']);
    });

    check('counts a file named in a lock that the pull request creates', () => {
      const repo = makeRepo({
        base: { 'AGENTS.md': 'old\n' },
        head: { [lockPath]: lock({ 'AGENTS.md': 'new\n' }), 'AGENTS.md': 'new\n' }
      });
      const result = run({ repo });
      assert.equal(result.outputs.changed, '2');
      assert.deepEqual(listOf(result), [lockPath, 'AGENTS.md']);
    });

    check('counts a file that the lock records with two different hashes', () => {
      const twoHashes = JSON.stringify({
        lock: 1,
        layers: {
          first: { files: { 'AGENTS.md': sha256('other\n') } },
          second: { files: { 'AGENTS.md': sha256('new\n') } }
        }
      });
      const repo = makeRepo({
        base: { [lockPath]: lock({ 'AGENTS.md': 'old\n' }), 'AGENTS.md': 'old\n' },
        head: { [lockPath]: twoHashes, 'AGENTS.md': 'new\n' }
      });
      const result = run({ repo });
      assert.deepEqual(listOf(result), [lockPath, 'AGENTS.md']);
    });

    check('lists a changed file when the lock cannot be read', () => {
      const atHead = makeRepo({
        base: { [lockPath]: lock({ 'AGENTS.md': 'old\n' }), 'AGENTS.md': 'old\n' },
        head: { [lockPath]: 'not json', 'AGENTS.md': 'new\n' }
      });
      assert.deepEqual(listOf(run({ repo: atHead })), [lockPath, 'AGENTS.md']);

      const atBase = makeRepo({
        base: { [lockPath]: 'not json', 'AGENTS.md': 'old\n' },
        head: { [lockPath]: lock({ 'AGENTS.md': 'new\n' }), 'AGENTS.md': 'new\n' }
      });
      assert.deepEqual(listOf(run({ repo: atBase })), [lockPath, 'AGENTS.md']);
    });

    check('counts a change to the lock alone, and one to the settings file alone', () => {
      const lockOnly = makeRepo({
        base: { [lockPath]: lock({ 'other.md': 'a\n' }) },
        head: { [lockPath]: lock({ 'other.md': 'b\n' }) }
      });
      assert.deepEqual(listOf(run({ repo: lockOnly })), [lockPath]);

      const settings = '.daystrom/agent-review.json';
      const settingsOnly = makeRepo({
        base: { [settings]: JSON.stringify({ add: [] }) },
        head: { [settings]: JSON.stringify({ add: [], note: 'changed' }) }
      });
      assert.deepEqual(listOf(run({ repo: settingsOnly })), [settings]);
    });
  });

  describe('protection of the git calls', () => {
    const diffOf = (repo) => {
      const result = run({ repo });
      return readFileSync(result.outputs.diff, 'utf8');
    };
    const changedRepo = () =>
      makeRepo({ base: { 'BYLAWS.md': 'old\n' }, head: { 'BYLAWS.md': 'new\n' } });
    const configFile = (text) => {
      const path = join(mkdtempSync(join(tmpdir(), 'scope-config-')), 'config');
      writeFileSync(path, text);
      return path;
    };

    check('a diff is not changed by the global configuration of the runner', () => {
      const repo = changedRepo();
      const diff = withEnv({ GIT_CONFIG_GLOBAL: configFile('[diff]\n\tnoprefix = true\n') }, () =>
        diffOf(repo)
      );
      assert.match(diff, /^--- a\/BYLAWS\.md$/m);
      assert.match(diff, /^\+\+\+ b\/BYLAWS\.md$/m);
    });

    check('a diff is not changed by the system configuration', () => {
      const repo = changedRepo();
      const diff = withEnv(
        { GIT_CONFIG_SYSTEM: configFile('[diff]\n\tnoprefix = true\n'), GIT_CONFIG_NOSYSTEM: '' },
        () => diffOf(repo)
      );
      assert.match(diff, /^--- a\/BYLAWS\.md$/m);
    });

    check('a command that refreshes the index runs no program named by the repository', () => {
      const repo = changedRepo();
      const marker = join(repo.dir, '..', `fsmonitor-marker-${process.pid}-${Date.now()}`);
      const hook = join(mkdtempSync(join(tmpdir(), 'scope-hook-')), 'fsmonitor.sh');
      writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
      git(repo.dir, 'config', 'core.fsmonitor', hook);
      scopeGit(repo.dir, ['status', '--porcelain']);
      assert.equal(existsSync(marker), false);
    });

    check('a command that makes a commit runs no hook of the repository', () => {
      const repo = changedRepo();
      const marker = join(repo.dir, '..', `hook-marker-${process.pid}-${Date.now()}`);
      const hook = join(repo.dir, '.git', 'hooks', 'pre-commit');
      mkdirSync(dirname(hook), { recursive: true });
      writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
      scopeGit(repo.dir, [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.com',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--allow-empty',
        '-q',
        '-m',
        'empty'
      ]);
      assert.equal(existsSync(marker), false);
    });
  });

  describe('linked Markdown files', () => {
    const files = (changes) =>
      makeRepo({
        base: {
          'skill/SKILL.md': 'See [the guide](../docs/guide.md#intro).\n',
          'docs/guide.md': 'Read [notes](notes.md) and [data](data.json).\n',
          'docs/notes.md': 'notes\n',
          'docs/data.json': '{}\n',
          'docs/other.md': 'other\n'
        },
        head: changes
      });

    check('counts a change to a Markdown file that an unchanged skill file links', () => {
      const result = run({ repo: files({ 'docs/guide.md': 'Read [notes](notes.md).\n' }) });
      assert.deepEqual(listOf(result), ['docs/guide.md']);
    });

    check('counts a change to a Markdown file that a linked file links', () => {
      const result = run({ repo: files({ 'docs/notes.md': 'changed\n' }) });
      assert.deepEqual(listOf(result), ['docs/notes.md']);
    });

    check('does not count a linked file that is not Markdown', () => {
      const result = run({ repo: files({ 'docs/data.json': '{"a":1}\n' }) });
      assert.equal(result.outputs.changed, '0');
    });

    check('does not count a Markdown file that no file of the set links', () => {
      const result = run({ repo: files({ 'docs/other.md': 'changed\n' }) });
      assert.equal(result.outputs.changed, '0');
    });
  });

  describe('the manifest', () => {
    const repo = () => makeRepo({ base: { 'BYLAWS.md': 'a\n' }, head: { 'BYLAWS.md': 'b\n' } });

    check('rejects a review.md with one byte changed', () => {
      const copy = makeCopy();
      writeFileSync(join(copy, 'review.md'), 'the questionz\n');
      const result = run({ repo: repo(), copy });
      assert.equal(result.code, 1);
      assert.equal(result.out, MANIFEST);
      assert.equal(result.outputs.changed, undefined);
    });

    check('rejects a copy with a file missing', () => {
      const copy = makeCopy();
      rmSync(join(copy, 'default-set.json'));
      const result = run({ repo: repo(), copy });
      assert.equal(result.code, 1);
      assert.equal(result.out, MANIFEST);
    });
  });

  describe('the settings file', () => {
    for (const [name, content] of [
      ['an array', '[]'],
      ['an add that is not a list', '{"add": "config/**"}'],
      ['an add with a non-string', '{"add": [1]}'],
      ['text that is not JSON', 'add: config']
    ]) {
      check(`rejects ${name}`, () => {
        const repo = makeRepo({
          base: { 'BYLAWS.md': 'a\n' },
          head: { 'BYLAWS.md': 'b\n', '.daystrom/agent-review.json': content }
        });
        const result = run({ repo });
        assert.equal(result.code, 1);
        assert.equal(result.out, SETTINGS);
      });
    }
  });

  check('writes the list and the diff outside the repository, for exactly the listed paths', () => {
    const repo = makeRepo({
      base: { 'BYLAWS.md': 'old line\n', 'src/a.ts': 'one\n', '.claude/agents/gone.txt': 'bye\n' },
      head: { 'BYLAWS.md': 'new line\n', 'src/a.ts': 'two\n', '.claude/agents/gone.txt': null }
    });
    const result = run({ repo });
    assert.equal(result.code, 0);
    assert.equal(result.outputs.changed, '2');
    for (const path of [result.outputs.list, result.outputs.diff]) {
      assert.match(relative(repo.dir, path), /^\.\./);
      assert.match(relative(result.outDir, path), /^[^.]/);
    }
    assert.deepEqual(listOf(result), ['.claude/agents/gone.txt', 'BYLAWS.md']);
    const diff = readFileSync(result.outputs.diff, 'utf8');
    assert.match(diff, /^-old line$/m);
    assert.match(diff, /^\+new line$/m);
    assert.match(diff, /^-bye$/m);
    assert.doesNotMatch(diff, /src\/a\.ts/);
    assert.doesNotMatch(diff, /two/);
  });

  describe('the copy committed in this repository', () => {
    check('passes the manifest check of the script', () => {
      const repo = makeRepo({ base: { 'BYLAWS.md': 'a\n' }, head: { 'BYLAWS.md': 'b\n' } });
      const result = run({ repo, copy: COMMITTED_COPY });
      assert.equal(result.code, 0);
      assert.notEqual(result.out, MANIFEST);
      assert.equal(result.outputs.changed, '1');
    });

    check('puts a change to the copy itself into the set, through the settings file', () => {
      const review = '.github/agent-review/review.md';
      const settings = '.daystrom/agent-review.json';
      const repo = makeRepo({
        base: { [settings]: committed(settings), [review]: 'a\n' },
        head: { [review]: 'b\n' }
      });
      const result = run({ repo, copy: COMMITTED_COPY });
      assert.equal(result.outputs.changed, '1');
      assert.deepEqual(listOf(result), [review]);

      const without = makeRepo({ base: { [review]: 'a\n' }, head: { [review]: 'b\n' } });
      assert.equal(run({ repo: without, copy: COMMITTED_COPY }).outputs.changed, '0');
    });
  });
});
