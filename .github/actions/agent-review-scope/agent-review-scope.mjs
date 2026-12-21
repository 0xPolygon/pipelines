// Decides whether a pull request changed a file that agents interpret, and
// writes what the reviewing agent is shown: the changed paths of the set and
// their diff.
//
// The reviewing agent has no tool that runs a command, and the pull request
// controls the checkout, so this script (run by the shared workflow, from the
// workflow's own checkout) computes the list and the diff itself and writes
// them outside the repository under review. A pull request can therefore
// neither supply its own list nor hide a change from the review.
//
// What is in the set is read from git objects at the base and at the head,
// never from the working tree, so the answer does not depend on what the
// checkout happens to hold.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MANIFEST_MISMATCH =
  "The agent review's content does not match its manifest, so it is not used. This is a defect in the repository of the shared workflow, not in this pull request.";
const SETTINGS_UNREADABLE =
  '.daystrom/agent-review.json cannot be read as the settings of the agent review: it must be an object whose key "add" is a list of patterns.';
const NOTHING_TO_DO =
  'No file that agents interpret changed in this pull request. The agent review has nothing to do.';

const SETTINGS_PATH = '.daystrom/agent-review.json';
const LOCK_PATH = '.daystrom/kit/lock.json';
const LIST_NAME = 'list.txt';
const DIFF_NAME = 'change.diff';
const MAX_BUFFER = 1024 * 1024 * 1024;
// Keeps one git command line far below the operating system's limit.
const PATHSPEC_BYTES_PER_CALL = 100_000;

// The repository under review controls its own configuration and hooks, and
// the runner's user and system configuration can change what git prints, so
// every call turns off the two ways a git command runs a program named there
// and reads no configuration but the repository's. The settings come after
// the environment and the caller's variables so that neither can undo them.
const gitRaw = (repo, args, extraEnv, encoding) =>
  execFileSync(
    'git',
    ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-C', repo, ...args],
    {
      encoding,
      maxBuffer: MAX_BUFFER,
      env: {
        ...process.env,
        ...extraEnv,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null'
      }
    }
  );

export const git = (repo, args, extraEnv = {}) => gitRaw(repo, args, extraEnv, 'utf8');

// A value from the environment is turned into a full commit id by git itself;
// --end-of-options stops one that starts with "-" being read as an option.
const resolveCommit = (repo, value) =>
  git(repo, ['rev-parse', '--verify', '--end-of-options', `${value}^{commit}`]).trim();

// Regular files of a commit, as a set of paths. Links and submodules are left
// out: their content is not Markdown text to read.
const listFiles = (repo, commit) => {
  const files = new Set();
  for (const entry of git(repo, ['ls-tree', '-r', '-z', '--full-tree', commit]).split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab === -1) continue;
    const [mode, type] = entry.slice(0, tab).split(' ');
    if (type === 'blob' && mode !== '120000') files.add(entry.slice(tab + 1));
  }
  return files;
};

// cat-file prints the stored bytes and nothing else: no textconv or other
// conversion that a configuration or attribute could ask for.
const readBlob = (repo, commit, path) => git(repo, ['cat-file', 'blob', `${commit}:${path}`]);
const readBlobBytes = (repo, commit, path) =>
  gitRaw(repo, ['cat-file', 'blob', `${commit}:${path}`], {}, null);

const manifestMatches = (copyDir) => {
  try {
    const source = JSON.parse(readFileSync(join(copyDir, 'source.json'), 'utf8'));
    return ['review.md', 'default-set.json'].every(
      (name) =>
        source.files?.[name] ===
        createHash('sha256')
          .update(readFileSync(join(copyDir, name)))
          .digest('hex')
    );
  } catch {
    return false;
  }
};

// "*" matches within one directory, "**" across directories.
const globToRegExp = (pattern) => {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char !== '*') {
      source += char.replace(/[.+?^$|(){}[\]\\]/g, '\\$&');
    } else if (pattern[i + 1] !== '*') {
      source += '[^/]*';
    } else if (pattern[i + 2] === '/') {
      source += '(?:.*/)?';
      i += 2;
    } else {
      source += '.*';
      i += 1;
    }
  }
  return new RegExp(`^${source}$`);
};

// The list "add" of the settings file at one commit, or null when the file is
// not a JSON object whose "add" is a list of strings.
const readAddedPatterns = (repo, commit, files) => {
  if (!files.has(SETTINGS_PATH)) return [];
  let settings;
  try {
    settings = JSON.parse(readBlob(repo, commit, SETTINGS_PATH));
  } catch {
    return null;
  }
  const valid =
    settings !== null &&
    typeof settings === 'object' &&
    !Array.isArray(settings) &&
    Array.isArray(settings.add) &&
    settings.add.every((pattern) => typeof pattern === 'string');
  return valid ? settings.add : null;
};

// The files that the Kit's lock lists, in any layer, as a map from path to the
// hash the lock records. A path recorded with two different values is left
// out: it cannot be said which one is true.
const readLockedHashes = (repo, commit, files) => {
  const locked = new Map();
  if (!files.has(LOCK_PATH)) return locked;
  try {
    const { layers } = JSON.parse(readBlob(repo, commit, LOCK_PATH));
    for (const layer of Object.values(layers ?? {})) {
      for (const [path, hash] of Object.entries(layer?.files ?? {})) {
        locked.set(path, locked.has(path) && locked.get(path) !== hash ? null : hash);
      }
    }
  } catch {
    // A lock that cannot be read lists nothing: more files are reviewed, never fewer.
    return new Map();
  }
  return locked;
};

// A file is stamped only when the lock at the base already lists its path and
// its content at the head is the one the lock at the head records. The base
// lock decides which paths the Kit owns, so a lock that the pull request
// creates, or an entry that it adds, stamps nothing: a pull request could
// otherwise name any file that agents interpret in the lock and leave it out
// of the review. The head lock only supplies the hash to compare with.
const readStampedPaths = ({ repo, base, baseFiles, head, headFiles }) => {
  const stamped = new Set();
  const listedAtBase = readLockedHashes(repo, base, baseFiles);
  for (const [path, hash] of readLockedHashes(repo, head, headFiles)) {
    if (typeof hash !== 'string' || !headFiles.has(path) || !listedAtBase.has(path)) continue;
    const actual = createHash('sha256')
      .update(readBlobBytes(repo, head, path))
      .digest('hex');
    if (actual === hash) stamped.add(path);
  }
  return stamped;
};

const isMarkdown = (path) => /\.md$/i.test(path);

// Targets of the links of a Markdown text that point at a path of the
// repository, as paths from its root. An address with a scheme, an anchor
// alone and a path that leaves the repository are not links to follow.
const linkedPaths = (text, from) => {
  const lines = [];
  let fence = null;
  for (const line of text.split('\n')) {
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence === null && opening) {
      fence = opening[1];
    } else if (
      fence !== null &&
      opening &&
      opening[1][0] === fence[0] &&
      opening[1].length >= fence.length
    ) {
      fence = null;
    } else if (fence === null) {
      lines.push(line.replace(/`[^`]*`/g, ''));
    }
  }
  const prose = lines.join('\n');
  const targets = [
    ...[...prose.matchAll(/\]\(\s*(<[^>\n]*>|[^)\s]*)/g)].map((m) => m[1]),
    ...[...prose.matchAll(/^ {0,3}\[[^\]\n]+\]:[ \t]*(<[^>\n]*>|\S+)/gm)].map((m) => m[1])
  ];
  const paths = [];
  for (const raw of targets) {
    let target = raw.replace(/^<|>$/g, '').split('#')[0].split('?')[0];
    if (target === '' || target.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    try {
      target = decodeURIComponent(target);
    } catch {
      // An undecodable target is taken as written.
    }
    const joined = posix.normalize(posix.join(posix.dirname(from), target));
    if (joined === '..' || joined.startsWith('../')) continue;
    paths.push(joined);
  }
  return paths;
};

export function main({
  env = process.env,
  log = console.log,
  setOutput = (name, value) => appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`)
} = {}) {
  const repo = resolve(env.REPOSITORY_DIR);
  const copyDir = resolve(env.COPY_DIR);

  if (!manifestMatches(copyDir)) {
    log(MANIFEST_MISMATCH);
    return 1;
  }
  const defaults = JSON.parse(readFileSync(join(copyDir, 'default-set.json'), 'utf8'));

  const base = resolveCommit(repo, env.BASE_SHA);
  const head = resolveCommit(repo, env.HEAD_SHA);
  const baseFiles = listFiles(repo, base);
  const headFiles = listFiles(repo, head);

  const patterns = [];
  for (const [commit, files] of [
    [base, baseFiles],
    [head, headFiles]
  ]) {
    const added = readAddedPatterns(repo, commit, files);
    if (added === null) {
      log(SETTINGS_UNREADABLE);
      return 1;
    }
    patterns.push(...added.map(globToRegExp));
  }

  const changed = git(repo, ['diff', '--name-only', '--no-renames', '-z', `${base}...${head}`])
    .split('\0')
    .filter(Boolean);

  const stamped = defaults.exceptStamped
    ? readStampedPaths({ repo, base, baseFiles, head, headFiles })
    : new Set();
  const skillDirs = [...baseFiles, ...headFiles]
    .filter((path) => posix.basename(path) === 'SKILL.md')
    .map((path) => posix.dirname(path).replace(/^\.$/, ''));
  const underDirectory = (path, directory) => directory === '' || path.startsWith(`${directory}/`);

  const inDefaultOrAdded = (path) => {
    // A change to what the review covers, or to what it excuses, starts it.
    if (path === LOCK_PATH || path === SETTINGS_PATH) return true;
    if (stamped.has(path)) return false;
    if (defaults.files?.includes(posix.basename(path))) return true;
    if (defaults.directories?.some((d) => underDirectory(path, d.replace(/\/+$/, '')))) return true;
    if (defaults.skillDirectories && skillDirs.some((d) => underDirectory(path, d))) return true;
    return patterns.some((pattern) => pattern.test(path));
  };

  // Every file at the head that is in the set, changed or not, then the
  // Markdown files they link, and those files' links, until none is new.
  const inSet = new Set([...headFiles].filter(inDefaultOrAdded));
  if (defaults.linkedFiles) {
    const queue = [...inSet];
    while (queue.length > 0) {
      const path = queue.pop();
      if (!isMarkdown(path)) continue;
      for (const target of linkedPaths(readBlob(repo, head, path), path)) {
        if (
          headFiles.has(target) &&
          isMarkdown(target) &&
          !stamped.has(target) &&
          !inSet.has(target)
        ) {
          inSet.add(target);
          queue.push(target);
        }
      }
    }
  }

  const listed = changed.filter((path) => inSet.has(path) || inDefaultOrAdded(path));
  setOutput('changed', String(listed.length));
  if (listed.length === 0) {
    log(NOTHING_TO_DO);
    return 0;
  }

  const outDir = resolve(env.OUTPUT_DIR);
  mkdirSync(outDir, { recursive: true });
  const listPath = join(outDir, LIST_NAME);
  const diffPath = join(outDir, DIFF_NAME);
  writeFileSync(listPath, `${listed.join('\n')}\n`);

  // The paths go after "--" in slices, in the order git lists them, which is
  // the order git diff prints them in, so the slices join into one diff.
  // Literal pathspecs: a name with "*" or ":" in it is a name, not a pattern.
  const slices = [];
  let slice = [];
  let bytes = 0;
  for (const path of listed) {
    if (bytes > PATHSPEC_BYTES_PER_CALL) {
      slices.push(slice);
      slice = [];
      bytes = 0;
    }
    slice.push(path);
    bytes += path.length + 1;
  }
  slices.push(slice);
  const diff = slices
    .map((paths) =>
      git(
        repo,
        [
          'diff',
          '--no-renames',
          '--no-ext-diff',
          '--no-textconv',
          '--text',
          '--no-color',
          `${base}...${head}`,
          '--',
          ...paths
        ],
        { GIT_LITERAL_PATHSPECS: '1' }
      )
    )
    .join('');
  writeFileSync(diffPath, diff);

  setOutput('list', listPath);
  setOutput('diff', diffPath);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
