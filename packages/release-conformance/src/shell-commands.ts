/**
 * Reads shell text the way the release rules need it: which commands publish a
 * package, which install or run repository code, and which package scripts a
 * command refers to. Nothing here runs a command; it only reads text.
 */

import { posix } from 'node:path';

/** Length of a backslash-newline at `at` (2, or 3 for CRLF), else 0: the only place bash joins two lines. */
const continuationLength = (text: string, at: number): number => {
  if (text[at + 1] === '\n') return 2;
  return text[at + 1] === '\r' && text[at + 2] === '\n' ? 3 : 0;
};

/**
 * Drops shell comments so a comment that names a publish command does not count
 * as running it. A `#` only starts a comment outside single and double quotes
 * and at the start of a word, so `echo "Release #12" && npm publish` keeps its
 * publish command. An unbalanced quote leaves later comments in place, which
 * errs towards seeing more commands, never fewer.
 */
export const stripShellComments = (text: string): string => {
  let out = '';
  let quote: '"' | "'" | undefined;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? '';
    if (quote !== undefined) {
      if (char === '\\' && quote === '"') {
        const join = continuationLength(text, index);
        if (join > 0) {
          out += ' ';
          index += join - 1;
          continue;
        }
        out += char + (text[index + 1] ?? '');
        index += 1;
        continue;
      }
      if (char === quote) quote = undefined;
      out += char;
      continue;
    }
    if (char === '\\') {
      const join = continuationLength(text, index);
      if (join > 0) {
        out += ' ';
        index += join - 1;
        continue;
      }
      out += char + (text[index + 1] ?? '');
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      out += char;
      continue;
    }
    const previous = text[index - 1];
    if (char === '#' && (previous === undefined || /\s/.test(previous))) {
      while (index + 1 < text.length && text[index + 1] !== '\n') index += 1;
      continue;
    }
    out += char;
  }
  return out;
};

/**
 * The one form every matcher reads: comments removed and backslash line continuations joined, in one
 * pass. A continuation joins only where bash joins: a comment ends at its newline whatever precedes it,
 * and `\\` before a newline is a literal backslash and a line break, so the next line stays its own.
 */
export const normalizeShell = (text: string): string => stripShellComments(text);

/** A package script a command runs by name, with the directories it was pointed at. */
export interface ScriptRef {
  name: string;
  /** A hook-style lookup (`npm test` reaches `test` if the package defines it): a missing script is not worth a notice. */
  optional?: boolean;
  /** The command says `--if-present`: an absent script runs nothing, but only an exact lookup can say it is absent. */
  ifPresent?: boolean;
  /** Directories named by `cd`, a working directory or a directory flag; empty means the repository root. */
  dirs: string[];
  /** True when the command runs in several workspace packages (`-r`, `--filter`, `--workspaces`). */
  wide: boolean;
  /** A bare `pnpm <word>` / `yarn <word>`: the word may be a package binary rather than a script. */
  bare?: boolean;
  /** Why the directory the command runs in is not known exactly (a `cd` the check cannot follow). */
  unplaced?: string;
  /**
   * Further directories the command may have run in when `unplaced` is set: every literal `cd` target seen
   * (alone and composed), the step's own directory and the repository root. They are read for a publish
   * (never hidden by a `cd` the check could not follow) but are not what decides that a script is absent.
   */
  alsoDirs?: string[];
  /**
   * Workspace selectors as written: pnpm `--filter` / `-F`, npm `--workspace` / `-w`, `yarn workspace <name>`.
   * The script runs only in the workspace packages they pick.
   */
  filters?: string[];
  /** pnpm `-r` / `--recursive`: the script runs in every workspace package that defines it. */
  recursive?: boolean;
  /** Which tool the `filters` were written for: pnpm selectors are names or paths, npm and yarn ones are names. Defaults to pnpm. */
  filterKind?: 'pnpm' | 'npm' | 'yarn';
  /** Selector flags the check does not model (`--filter-prod`, `--workspace-root`), as written: they read every package. */
  unmodelled?: string[];
  /** Something in reach of the command (a flag, or the job's env or run lines) may add the workspace root to `-r`. */
  rootAdded?: boolean;
}

/** Text that names the setting which adds the workspace root to `-r`: a flag, an `.npmrc` key, an environment variable. */
export const INCLUDE_ROOT_SETTING = /include[-_]?workspace[-_]?root/i;

export interface ShellFacts {
  /** An explicit publish command: `<manager> publish`, `changeset publish` and the like. */
  publishes: boolean;
  /** `publishes`, except a command that carries `--dry-run` (it plans and publishes nothing). */
  livePublishes: boolean;
  /**
   * Targets (as written, unquoted) of redirections by a command that is not itself a package-manager
   * install, other than `/dev/null`, stderr or the step summary: whatever such a command prints (a
   * token, say) lands in that file.
   */
  fileWrites: string[];
  /** Installs dependencies or runs a build, test or lint step, or runs a tool from the repository. */
  runsCode: boolean;
  /**
   * Runs anything that could execute repository or third-party code, other than a known-harmless
   * command (`echo`, `rm`, `mktemp`...) or an install that runs no lifecycle script and reads no
   * `.pnpmfile.cjs` (`--ignore-scripts`, plus `--ignore-pnpmfile` for pnpm). Wider than `runsCode`: an
   * unknown command or a package script of any name counts. It decides whether a token on a step is confined.
   */
  runsOther: boolean;
  /**
   * A command other than a publish runs something the allowlist does not clear (`runsOther`, minus the
   * publish command itself, whose lifecycle scripts stay judged by `runsCode` as before).
   */
  runsOtherCode: boolean;
  scripts: ScriptRef[];
  /**
   * Runners that fetch a package from the registry at run time and run it (`npx`, `pnpm dlx`, `npm exec`),
   * named as written. `pnpm exec` is not one: it resolves from the lockfile.
   */
  registryRunners: string[];
  /** Each runner with the command text it was read from, so a finding can name the command's own line. */
  runnerSites: { runner: string; segment: string }[];
  /** A command nests wrappers deeper than the parser follows; it is treated as publishing and running code. */
  tooDeep?: boolean;
  /**
   * The one global change a publishing job may make: an npm self-upgrade at an exact version, or
   * `corepack enable`. Any other global install runs the installed package's code and counts as code.
   */
  allowedGlobal?: boolean;
  /** The allowed global change is the npm self-upgrade, the one install an npm registry setting can redirect. */
  npmSelfUpgrade?: boolean;
  /** The command is a global install of npm itself, whether or not it is the allowed exact-version form. */
  npmUpgradeAttempt?: boolean;
  /** Each command that globally installs npm itself, as written, and whether the check clears it on its own. */
  npmUpgrades: { command: string; allowed: boolean }[];
}

/**
 * True for the word `publish`, alone or with shell syntax glued to it (`publish>out.log`, `publish<<<y`,
 * `publish\n` inside printed text). A name that merely starts with it (`publishConfig`, `publish-please`,
 * `publish:docs`) is not. A single anchored test, so the cost is linear in the word.
 */
export const isPublishWord = (word: string): boolean => /^publish(?:[^A-Za-z0-9_:-]|$)/.test(word);

/**
 * npm resolves any unambiguous prefix of a command name, and `pu`, `pub`, `publ`, `publi` and `publis`
 * all resolve to `publish` (checked with the npm command table: `p` alone is ambiguous). Other managers
 * are not given prefixes here: none is known to accept them.
 */
export const isNpmPublishWord = (word: string): boolean =>
  /^pu(?:b(?:l(?:i(?:s(?:h)?)?)?)?)?(?:[^A-Za-z0-9_:-]|$)/.test(word);

/** The publish-word test for one tool: npm also accepts its abbreviations. */
export const publishWordTest = (tool: string): ((word: string) => boolean) =>
  tool === 'npm' ? isNpmPublishWord : isPublishWord;

/**
 * Drops an `@<version or tag>` suffix from a tool word (`npm@11` is `npm`, `@changesets/cli@3` is
 * `@changesets/cli`), so a pinned or tagged tool is read as the tool. The scope's own leading `@` stays.
 */
export const stripVersion = (word: string): string => {
  const at = word.indexOf('@', 1);
  return at > 0 ? word.slice(0, at) : word;
};

const noFacts = (): ShellFacts => ({
  publishes: false,
  livePublishes: false,
  fileWrites: [],
  runsCode: false,
  runsOther: false,
  runsOtherCode: false,
  scripts: [],
  registryRunners: [],
  runnerSites: [],
  npmUpgrades: []
});

const merge = (into: ShellFacts, from: ShellFacts): void => {
  if (from.publishes) into.publishes = true;
  if (from.livePublishes) into.livePublishes = true;
  into.fileWrites.push(...from.fileWrites);
  if (from.runsCode) into.runsCode = true;
  if (from.runsOther) into.runsOther = true;
  if (from.runsOtherCode) into.runsOtherCode = true;
  if (from.tooDeep) into.tooDeep = true;
  if (from.npmSelfUpgrade) into.npmSelfUpgrade = true;
  into.npmUpgrades.push(...from.npmUpgrades);
  into.scripts.push(...from.scripts);
  into.registryRunners.push(...from.registryRunners);
  into.runnerSites.push(...from.runnerSites);
};

const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'lerna']);
/**
 * npm's documented command aliases, taken from the `aliases:` line of each page under
 * `docs/content/commands/` (npm 11.20): npm-init, npm-install, npm-ci, npm-install-ci-test,
 * npm-install-test, npm-run, npm-test and npm-exec. Each alias reads exactly as its command does, so the
 * parser and the text test both go through `canonicalNpmSub` and cannot drift apart. `create`, the other
 * alias of `init`, is left out on purpose: it is a runner even without an argument, `init` is not.
 */
const NPM_ALIASES: Record<string, readonly string[]> = {
  init: ['innit'],
  install: [
    'add',
    'i',
    'in',
    'ins',
    'inst',
    'insta',
    'instal',
    'isnt',
    'isnta',
    'isntal',
    'isntall'
  ],
  ci: ['clean-install', 'ic', 'install-clean', 'isntall-clean'],
  'install-test': ['it', 'install-ci-test', 'cit', 'clean-install-test', 'sit'],
  run: ['run-script', 'rum', 'urn'],
  test: ['tst', 't'],
  exec: ['x']
};
const NPM_CANONICAL = new Map(
  Object.entries(NPM_ALIASES).flatMap(([command, aliases]) =>
    aliases.map((alias) => [alias, command] as const)
  )
);
/** The command an npm subcommand word names, with documented aliases resolved. */
export const canonicalNpmSub = (sub: string): string => NPM_CANONICAL.get(sub) ?? sub;
/** Runs a package binary that is not installed yet: the command that follows is the real one. */
const BINARY_RUNNERS = new Set(['npx', 'pnpx', 'bunx']);
const CODE_SUBCOMMANDS = new Set([
  'install',
  'i',
  'ci',
  'add',
  'test',
  't',
  'build',
  'lint',
  'install-test',
  'it',
  'rebuild',
  'rb'
]);
/** Subcommands that put a package on the machine's global path (or change one already there). */
const GLOBAL_CHANGE_SUBCOMMANDS = new Set([
  'install',
  'i',
  'add',
  'ci',
  'install-test',
  'it',
  'update',
  'up',
  'upgrade',
  'link',
  'ln'
]);
/** An npm self-upgrade names npm at one exact version, so what installs is fixed and reviewable. */
const EXACT_NPM_SELF_UPGRADE = /^npm@\d+\.\d+\.\d+$/;
const GLOBAL_FLAG_WORDS = new Set(['-g', '--global', '--location=global']);
/** A redirection word: `>file`, `>>file`, `2>&1`, `&>file`, or a bare operator whose target is the next word. */
const REDIRECTION_WORD = /^(?:[0-9]*|&)>>?(?:&[0-9-]+|\S*)$/;
const REDIRECTION_OPERATOR = /^(?:[0-9]*|&)>>?$/;
/** A forwarded-arguments word (`"$@"`, `$*`) stands for flags and packages the caller chose. */
const FORWARDED_ARGS_WORD = /^["']?\$[@*]["']?$/;
/**
 * `npm install|i <global flag> npm@<x.y.z>` and nothing else: no other flag, word or forwarded arguments,
 * and only shell redirections after it. The package manager's name has already been taken off `rest`.
 */
const isExactNpmSelfUpgrade = (rest: string[]): boolean => {
  const kept: string[] = [];
  let redirected = false;
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index] ?? '';
    if (REDIRECTION_WORD.test(token)) {
      redirected = true;
      if (REDIRECTION_OPERATOR.test(token)) index += 1;
    } else if (redirected) return false;
    else kept.push(token);
  }
  if (kept.some((token) => FORWARDED_ARGS_WORD.test(token))) return false;
  let globalFlags = 0;
  const words: string[] = [];
  for (let index = 0; index < kept.length; index += 1) {
    const token = kept[index] ?? '';
    if (!token.startsWith('-')) words.push(token);
    else if (GLOBAL_FLAG_WORDS.has(token)) globalFlags += 1;
    else if (OUTPUT_ONLY_FLAGS.has(token)) continue;
    else if (token === '--loglevel') {
      // The value is the next word; any level outside the list (or none) leaves the flag unread.
      if (!LOG_LEVELS.has(kept[index + 1] ?? '')) return false;
      index += 1;
    } else if (!(token.startsWith('--loglevel=') && LOG_LEVELS.has(token.slice(11)))) return false;
  }
  return (
    globalFlags === 1 &&
    words.length === 2 &&
    (words[0] === 'install' || words[0] === 'i') &&
    EXACT_NPM_SELF_UPGRADE.test(words[1] ?? '')
  );
};
/** Flags that change only what npm prints or checks on the side, never what it installs or from where. */
const OUTPUT_ONLY_FLAGS = new Set([
  '--no-fund',
  '--no-audit',
  '--silent',
  '-s',
  '--quiet',
  '-q',
  '--no-progress',
  '--no-update-notifier'
]);
const LOG_LEVELS = new Set([
  'silent',
  'error',
  'warn',
  'notice',
  'http',
  'info',
  'verbose',
  'silly'
]);
/** `corepack` subcommands that download a package manager, so they run code the repository did not vouch for. */
const COREPACK_FETCH_SUBCOMMANDS = new Set(['prepare', 'install', 'use', 'up']);
/** A command that carried the allowance but runs more than it names: the install now counts as code. */
const withoutAllowedGlobal = (facts: ShellFacts): ShellFacts =>
  facts.allowedGlobal === true
    ? { ...facts, allowedGlobal: false, npmSelfUpgrade: false, runsCode: true }
    : { ...facts, allowedGlobal: false, npmSelfUpgrade: false };
/** Commands that add arguments to, or choose, the command they run, so what runs is no longer what is written. */
const ARGUMENT_ADDING_WRAPPERS = new Set(['xargs', 'parallel', 'find', 'fd', 'entr', 'rargs']);
const CODE_SCRIPTS = /^(?:build|test|lint|prepublishOnly|prepublish|prepare|prepack)(?::.*)?$/;
const RUN_SUBCOMMANDS = new Set(['run', 'run-script']);
const EXEC_SUBCOMMANDS = new Set(['exec', 'dlx', 'x']);

/**
 * The runner name when `<manager> <sub>` fetches from the registry at run time, else undefined.
 * npm resolves any unambiguous prefix of a command name and `exe` is the only abbreviation of `exec`
 * (`ex` also starts `explain` and `explore`); `x` is npm's and bun's alias. `pnpm exec` and `yarn exec`
 * run what the lockfile installed, so they are not registry runners.
 */
export const registryRunner = ({
  manager,
  sub,
  arg
}: {
  manager: string;
  sub: string;
  /** The word after the subcommand, when there is one that is not a flag. */
  arg?: string;
}): string | undefined => {
  if (manager === 'npm' && (sub === 'exec' || sub === 'exe' || sub === 'x')) return `npm ${sub}`;
  if (manager === 'bun' && sub === 'x') return 'bun x';
  if ((manager === 'pnpm' || manager === 'yarn') && sub === 'dlx') return `${manager} dlx`;
  // `<manager> create <x>` runs the `create-<x>` package; `npm init <x>` is the same thing. A bare
  // `npm init` only writes a package.json, so it needs a package argument. pnpm, yarn and bun init do not fetch.
  if (sub === 'create' && PACKAGE_MANAGER_CREATORS.has(manager)) return `${manager} create`;
  if (manager === 'npm' && canonicalNpmSub(sub) === 'init' && arg !== undefined) return 'npm init';
  return undefined;
};
const PACKAGE_MANAGER_CREATORS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/** Subcommands that wrap another command whose own words follow (`npm stage publish`, `yarn npm publish`). */
const WRAPPING_SUBCOMMANDS = new Set([
  'stage',
  'npm',
  'workspaces',
  'workspace',
  'foreach',
  'recursive',
  'multi'
]);
/** Package-manager commands that are not a package script, so `pnpm <word>` for these is not a script. */
const BUILTIN_COMMANDS = new Set([
  'access',
  'approve-builds',
  'audit',
  'bin',
  'cache',
  'config',
  'create',
  'deploy',
  'deprecate',
  'dist-tag',
  'env',
  'fetch',
  'help',
  'import',
  'info',
  'init',
  'licenses',
  'link',
  'list',
  'login',
  'logout',
  'ls',
  'node',
  'outdated',
  'owner',
  'pack',
  'patch',
  'patch-commit',
  'prune',
  'publish',
  'remove',
  'rm',
  'root',
  'set',
  'setup',
  'store',
  'team',
  'token',
  'unlink',
  'unpublish',
  'up',
  'update',
  'upgrade',
  'version',
  'view',
  'whoami',
  'why'
]);
const SHELL_KEYWORDS = new Set([
  'if',
  'then',
  'else',
  'elif',
  'do',
  'while',
  'until',
  '!',
  '{',
  '(',
  'corepack'
]);
/**
 * Commands that run the command that follows them. Their own flags (and the values some flags
 * take) are skipped to reach it, so `timeout 300 npm publish` and `xargs -n1 npm publish` read as
 * the publish they run.
 */
const WRAPPER_VALUE_FLAGS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    'xargs',
    new Set([
      '-a',
      '-d',
      '-E',
      '-e',
      '-I',
      '-i',
      '-L',
      '-l',
      '-n',
      '-P',
      '-s',
      '--arg-file',
      '--delimiter',
      '--max-args',
      '--max-procs',
      '--max-lines',
      '--max-chars'
    ])
  ],
  ['timeout', new Set(['-s', '--signal', '-k', '--kill-after'])],
  [
    'sudo',
    new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U', '-R', '--user', '--group'])
  ],
  ['doas', new Set(['-u', '-C'])],
  ['env', new Set(['-u', '-C', '--unset', '--chdir'])],
  ['nice', new Set(['-n', '--adjustment'])],
  ['ionice', new Set(['-c', '-n', '-p', '-P', '-u'])],
  ['exec', new Set(['-a'])],
  ['nohup', new Set()],
  ['time', new Set(['-f', '-o', '--format', '--output'])],
  ['command', new Set()],
  ['setsid', new Set()],
  ['stdbuf', new Set(['-i', '-o', '-e'])],
  ['cross-env', new Set()],
  ['cross-env-shell', new Set()],
  ['retry', new Set(['-t', '-d', '--times', '--delay', '--max-tries'])],
  ['watch', new Set(['-n', '--interval', '-d'])],
  ['parallel', new Set(['-j', '-n', '-N', '-S', '-a', '--jobs', '--sshlogin'])]
]);
/** Tools that run the command after `--` once they have loaded secrets or an env file. */
const DASH_DASH_WRAPPERS = new Set([
  'doppler',
  'op',
  'dotenv',
  'dotenvx',
  'dotenv-cli',
  'infisical'
]);
const DASH_DASH_VALUE_FLAGS = new Set([
  '-e',
  '-f',
  '-c',
  '-p',
  '-v',
  '-o',
  '--env-file',
  '--project',
  '--config',
  '--env',
  '--environment'
]);
const DOCKER_VALUE_FLAGS = new Set([
  '-e',
  '-v',
  '-w',
  '-u',
  '-p',
  '-l',
  '-h',
  '-m',
  '--env',
  '--env-file',
  '--volume',
  '--workdir',
  '--user',
  '--name',
  '--entrypoint',
  '--network',
  '--platform',
  '--publish',
  '--label',
  '--hostname',
  '--mount',
  '--memory',
  '--cpus'
]);
/** Commands that take their command as a quoted string argument (or run a shell on one), so each quoted string is read as shell text. */
const STRING_RUNNERS = new Set([
  'trap',
  'bash',
  'sh',
  'zsh',
  'dash',
  'ksh',
  'su',
  'script',
  'watch',
  'eval',
  'concurrently',
  'start-server-and-test',
  'parallel',
  'docker',
  'podman',
  'nix',
  'nix-shell',
  'ssh',
  'flock',
  'xargs',
  'retry',
  'cross-env-shell',
  'npm-run-all',
  'run-p',
  'run-s'
]);
const SHELL_NAMES = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
const DURATION = /^\d+(?:\.\d+)?[smhd]?$/;
/** Nesting deeper than this is not a real command line; the parser stops following it and fails closed. */
const MAX_DEPTH = 8;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const DIR_FLAGS = new Set(['--dir', '-C', '--prefix', '--cwd']);
const WIDE_FLAGS = new Set(['-r', '--recursive', '--workspaces', '-ws', '--filter', '-F']);

/** Value flags of the publish commands, so `npm --tag beta publish` still reads `publish` as the subcommand. */
const PUBLISH_VALUE_FLAGS = new Set([
  '--tag',
  '--registry',
  '--otp',
  '--access',
  '--userconfig',
  '--globalconfig',
  '--cache',
  '--loglevel',
  '--publish-branch',
  '--scope',
  '--dist-tag',
  '--npm-tag',
  '--git-remote',
  '--reporter',
  '--config'
]);

/** Flags that take a separate value, so the value is not the subcommand. */
const flagTakesValue = ({ manager, flag }: { manager: string; flag: string }): boolean => {
  if (DIR_FLAGS.has(flag) || flag === '--filter' || flag === '-F' || flag === '--filter-prod')
    return true;
  if (flag === '--workspace') return true;
  if (PUBLISH_VALUE_FLAGS.has(flag)) return true;
  if (flag === '-w' || flag === '-m') return manager === (flag === '-w' ? 'npm' : 'lerna');
  return flag === '--package' || flag === '-p';
};

const QUOTES = new Set(['"', "'", '`']);

/** Strips quote characters from both ends of a word, by index so the cost is linear in its length. */
export const unquote = (token: string): string => {
  let start = 0;
  let end = token.length;
  while (start < end && QUOTES.has(token[start] ?? '')) start += 1;
  while (end > start && QUOTES.has(token[end - 1] ?? '')) end -= 1;
  return token.slice(start, end);
};

/** Index of the word after a `NAME=value` word, past the rest of a quoted value that holds spaces. */
const skipAssignment = ({ words, index }: { words: string[]; index: number }): number => {
  const token = words[index] ?? '';
  const value = token.slice(token.indexOf('=') + 1);
  const open = value[0];
  let next = index + 1;
  if ((open === '"' || open === "'") && !(value.length > 1 && value.endsWith(open))) {
    while (next < words.length && !(words[next] ?? '').endsWith(open)) next += 1;
    next += 1;
  }
  return next;
};

/**
 * Unquotes words one by one, but reads a quoted `NAME="a b"` value from the raw words first: once the
 * quotes are stripped the end of the value can no longer be found, and `PATH="$PATH"` would swallow
 * the rest of the line. Each assignment becomes a single word without quotes.
 */
const unquoteWords = (raw: string[]): string[] => {
  const out: string[] = [];
  let index = 0;
  while (index < raw.length) {
    const token = raw[index] ?? '';
    if (!ASSIGNMENT.test(token)) {
      out.push(unquote(token));
      index += 1;
      continue;
    }
    const next = skipAssignment({ words: raw, index });
    out.push(
      raw
        .slice(index, next)
        .map((word, at) =>
          at === 0
            ? word.slice(0, word.indexOf('=') + 1) + unquote(word.slice(word.indexOf('=') + 1))
            : unquote(word)
        )
        .join(' ')
    );
    index = next;
  }
  return out;
};

/** An environment assignment that turns lifecycle scripts off for the package manager it prefixes. */
const IGNORE_SCRIPTS_ENV = /^npm_config_ignore_scripts=["']?(?:true|1)["']?$/i;
/** The word after a bare `--ignore-scripts` that switches it off: false, 0, no, quoted or not, or not a plain word. */
const IGNORE_SCRIPTS_OFF_VALUE = /^["']?(?:false|0|no)["']?$/i;
/** A value built by the shell (`$X`, a substitution) is not known to be `true`. */
const isShellBuilt = (word: string): boolean => /[$`(]/.test(word);
const IGNORE_SCRIPTS_FLAG = /^--ignore-scripts(?:=(?:true|1))?$/;
/**
 * pnpm reads `.pnpmfile.cjs` at install time and runs it, even with `--ignore-scripts`; only
 * `--ignore-pnpmfile` stops that, so an install is confined for pnpm only when it carries both.
 */
const IGNORE_PNPMFILE_FLAG = /^--ignore-pnpmfile(?:=(?:true|1))?$/;
const IGNORE_PNPMFILE_OVERRIDE_FLAG =
  /^(?:--no-ignore-pnpmfile|--ignore-pnpmfile=(?!(?:true|1)$).*|--config\.ignore-pnpmfile.*|--global-pnpmfile.*)$/;
/** Any later word that can switch the setting back on, so an install that also says so is read. */
const IGNORE_SCRIPTS_OVERRIDE_ENV = /^npm_config_ignore_scripts=/i;
const IGNORE_SCRIPTS_OVERRIDE_FLAG =
  /^(?:--no-ignore-scripts|--ignore-scripts=(?!(?:true|1)$).*|--config\.ignore-scripts.*)$/;

/**
 * Words with `--ignore-scripts` placed after a package manager's name, for a command that carried
 * `npm_config_ignore_scripts=true` in its environment: the install then reads no lifecycle script.
 */
const withIgnoreScripts = ({
  words,
  overridden
}: {
  words: string[];
  overridden: boolean;
}): string[] => {
  const [first, ...rest] = words;
  return first !== undefined && PACKAGE_MANAGERS.has(stripVersion(basename(first)))
    ? [first, '--ignore-scripts', ...(overridden ? ['--no-ignore-scripts'] : []), ...rest]
    : words;
};

/**
 * Splits on whitespace, but keeps a `${{ ... }}` expression inside one word, so
 * `NPM_TOKEN=${{ secrets.NPM_TOKEN }} pnpm build` is an assignment followed by the command, not a command
 * named `secrets.NPM_TOKEN`.
 */
const splitWords = (text: string): string[] => text.match(/(?:\$\{\{[\s\S]*?\}\}|\S)+/g) ?? [];

/** Words of one command with leading shell keywords, variable assignments and wrappers removed. */
const commandWords = (segment: string): { words: string[]; prefixed: boolean } => {
  const raw = splitWords(segment.trim().replace(/^[({]+\s*/, ''));
  let index = 0;
  let ignoreScripts = false;
  let overridden = false;
  let prefixed = false;
  while (index < raw.length) {
    const token = raw[index] ?? '';
    // `corepack enable` is judged as itself (it only writes shims); other corepack words run the manager that follows.
    if (token === 'corepack' && raw[index + 1] === 'enable') break;
    // `corepack prepare`, `install`, `use` and `up` download a manager: judged as themselves, not as the manager that follows.
    if (token === 'corepack' && COREPACK_FETCH_SUBCOMMANDS.has(raw[index + 1] ?? '')) break;
    if (SHELL_KEYWORDS.has(token)) {
      // `corepack npm ...` runs the manager corepack pins, which is not the manager as written.
      if (token === 'corepack') prefixed = true;
      index += 1;
      continue;
    }
    // `function name { body; }` on one line: the keyword and name are dropped and the body is read as a command.
    if (token === 'function' && index + 1 < raw.length) {
      index += 2;
      continue;
    }
    if (ASSIGNMENT.test(token)) {
      prefixed = true;
      if (IGNORE_SCRIPTS_ENV.test(token)) ignoreScripts = true;
      else if (IGNORE_SCRIPTS_OVERRIDE_ENV.test(token)) overridden = true;
      index = skipAssignment({ words: raw, index });
      continue;
    }
    break;
  }
  const words = unquoteWords(raw.slice(index));
  return { words: ignoreScripts ? withIgnoreScripts({ words, overridden }) : words, prefixed };
};

const basename = (word: string): string => word.replace(/^.*\//, '');

const tooDeepFacts = (): ShellFacts => ({
  publishes: true,
  livePublishes: true,
  fileWrites: [],
  runsCode: true,
  runsOther: true,
  runsOtherCode: false,
  scripts: [],
  registryRunners: [],
  runnerSites: [],
  npmUpgrades: [],
  tooDeep: true
});

/** The command a wrapper runs: its own flags (and their values), assignments and a leading duration skipped. */
const wrappedCommand = ({ name, rest }: { name: string; rest: string[] }): string[] => {
  const valueFlags = WRAPPER_VALUE_FLAGS.get(name) ?? new Set<string>();
  let index = 0;
  let sawDuration = false;
  let ignoreScripts = false;
  let overridden = false;
  while (index < rest.length) {
    const token = rest[index] ?? '';
    if (token === '--') {
      index += 1;
      break;
    }
    if (token.startsWith('-') && token.length > 1) {
      index += valueFlags.has(token) ? 2 : 1;
      continue;
    }
    if (
      (name === 'env' || name === 'cross-env' || name === 'cross-env-shell') &&
      ASSIGNMENT.test(token)
    ) {
      if (IGNORE_SCRIPTS_ENV.test(token)) ignoreScripts = true;
      else if (IGNORE_SCRIPTS_OVERRIDE_ENV.test(token)) overridden = true;
      index = skipAssignment({ words: rest, index });
      continue;
    }
    if ((name === 'timeout' || name === 'retry') && !sawDuration && DURATION.test(token)) {
      sawDuration = true;
      index += 1;
      continue;
    }
    break;
  }
  const words = rest.slice(index);
  return ignoreScripts ? withIgnoreScripts({ words, overridden }) : words;
};

/** `bash -c "<command>"`: the words after the `-c` flag are the command it runs. */
const shellCommandString = (rest: string[]): string[] => {
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index] ?? '';
    if (!token.startsWith('-') && !token.startsWith('+')) return [];
    if (/^[-+][A-Za-z]*c[A-Za-z]*$/.test(token)) return rest.slice(index + 1);
    // An option cluster ending in `o` (`-euo pipefail`) takes the option name as its value.
    if (/^[-+][A-Za-z]*o$/.test(token)) index += 1;
  }
  return [];
};

/** The command after the first `--`, or after the tool's own flags when there is none (`doppler run -- cmd`, `dotenv -e .env cmd`). */
const afterDashDash = (rest: string[]): string[] => {
  const at = rest.indexOf('--');
  if (at >= 0) return rest.slice(at + 1);
  let index = rest[0] === 'run' ? 1 : 0;
  while (index < rest.length && (rest[index] ?? '').startsWith('-'))
    index += DASH_DASH_VALUE_FLAGS.has(rest[index] ?? '') ? 2 : 1;
  return rest.slice(index);
};

/** `su user -c cmd`, `script -qc cmd`, `nix develop -c cmd`: the words after the command flag. */
const afterCommandFlag = (rest: string[]): string[] => {
  const at = rest.findIndex((token) => /^-[A-Za-z]*c$/.test(token) || token === '--command');
  return at < 0 ? [] : rest.slice(at + 1);
};

/** `docker run [flags] <image> <command>`: the command after the image (or the container for `exec`). */
const dockerCommand = (rest: string[]): string[] => {
  if (rest[0] !== 'run' && rest[0] !== 'exec') return [];
  let index = 1;
  while (index < rest.length) {
    const token = rest[index] ?? '';
    if (token === '--') {
      index += 1;
      break;
    }
    if (!token.startsWith('-')) break;
    index += DOCKER_VALUE_FLAGS.has(token) ? 2 : 1;
  }
  return rest.slice(index + 1);
};

/** `find ... -exec <command> {} \;` runs the command that follows the `-exec` family flag. */
const findExecCommand = (rest: string[]): string[] => {
  const at = rest.findIndex((token) => ['-exec', '-execdir', '-ok', '-okdir'].includes(token));
  return at < 0 ? [] : rest.slice(at + 1);
};

/**
 * Release tools that publish a package when run with no subcommand: `semantic-release`, `release-it`
 * and `np`. Matched as the command word only (after any path and `@version` are dropped), never as an
 * argument or a substring, so `npm`, `np-helper` and `echo np` are not publishes.
 */
const PUBLISH_BINARIES = new Set(['semantic-release', 'release-it', 'np']);
/** Flags that make one of those tools plan or preview without publishing. */
const DRY_RUN_FLAGS = new Set(['--dry-run', '-d', '--preview']);

/**
 * Confinement is an allowlist: in a step that holds the npm token, a command is harmless only when it
 * is a confined install or one of these, and every other word (an unknown tool, a variable, a path, a
 * wrapper around either) may run repository or third-party code. Each entry only prints, tests,
 * sets shell state or removes or creates a file, and runs nothing of the repository's:
 * - `echo`, `printf`, `cat`: print text (a file write is caught from the redirection, not the command);
 * - `test`, `[`, `[[`, `true`, `false`, `:`: conditions that run nothing;
 * - `export`, `unset`, `set`, `local`, `declare`, `readonly`, `shift`, `return`, `exit`: shell state;
 * - `trap`: registers a handler; quoted handler text is read as commands of its own, and an unquoted
 *   handler is inert only when it is `-` or a function the same text defines;
 * - `mktemp`, `mkdir`, `rm`, `chmod`: create, remove or mark a file;
 * - `read`, `umask`: read a line into variables, set the file-creation mask;
 * - `case`, `esac`, `for`, `in`, `select`, `fi`, `done`, `then`, `else`, `elif`, `do`,
 *   `while`, `until`, `}`, `{`, `;;`: shell syntax, whose bodies are read as commands of their own.
 * A function the same text defines is also inert at its call site, because its body is read.
 */
const INERT_COMMANDS = new Set([
  'echo',
  'printf',
  'cat',
  'test',
  '[',
  '[[',
  'true',
  'false',
  ':',
  'export',
  'unset',
  'set',
  'local',
  'declare',
  'readonly',
  'shift',
  'return',
  'exit',
  'trap',
  'read',
  'umask',
  'mktemp',
  'mkdir',
  'rm',
  'chmod',
  'case',
  'esac',
  'for',
  'in',
  'select',
  'fi',
  'done',
  'then',
  'else',
  'elif',
  'do',
  'while',
  'until',
  '}',
  '{',
  ';;'
]);
/** Wrappers that run nothing when no command follows them (`env` prints, `xargs` runs `echo`). */
const WRAPPERS_INERT_ALONE = new Set([
  'env',
  'time',
  'nohup',
  'exec',
  'command',
  'nice',
  'ionice',
  'timeout',
  'setsid',
  'stdbuf',
  'xargs',
  'sudo',
  'doas'
]);
/**
 * True when the words leave a dry-run flag switched on at the end: the last of several dry-run flags wins,
 * `--dry-run false` (or `0`, `no`, or a value the shell builds) and `--dry-run=<not true>` switch it off, and
 * `--no-dry-run` does too. Mirrors how `--ignore-scripts` is read.
 */
const isDryRun = ({
  words,
  flags = new Set(['--dry-run'])
}: {
  words: string[];
  flags?: ReadonlySet<string>;
}): boolean => {
  let dry = false;
  for (let index = 0; index < words.length; index += 1) {
    // The shell removes a backslash before it passes a word on, so `\--no-dry-run` reaches npm as `--no-dry-run`.
    const token = (words[index] ?? '').replace(/\\(.)/g, '$1');
    // Fail closed: npm reads `--no-` prefixes case-insensitively, expands unique abbreviations and splits
    // `--flag=value`, so a flag word is a dry run only in the exact spellings below; any other flag that
    // names `dry`, or starts `--no-d`, switches it off.
    if (flags.has(token)) {
      const next = words[index + 1] ?? '';
      dry = !(IGNORE_SCRIPTS_OFF_VALUE.test(next) || isShellBuilt(next));
    } else if (/^--dry-run=["']?(?:true|1)["']?$/.test(token)) dry = true;
    else if (token.startsWith('-') && (/dry/i.test(token) || /^--no-d/i.test(token))) dry = false;
  }
  return dry;
};

const classify = ({
  words,
  dirs,
  depth = 0
}: {
  words: string[];
  dirs: string[];
  depth?: number;
}): ShellFacts => {
  if (depth > MAX_DEPTH) return tooDeepFacts();
  const [first = '', ...rest] = words;
  const name = stripVersion(basename(first));
  const inner = (next: string[]): ShellFacts =>
    next.length === 0 ? noFacts() : classify({ words: next, dirs, depth: depth + 1 });
  /** A command that always runs something: its own facts, with `runsOther` forced on. */
  const alwaysRuns = (next: string[]): ShellFacts => ({
    ...inner(next),
    runsOther: true,
    allowedGlobal: false
  });
  if (PACKAGE_MANAGERS.has(name)) {
    const facts = classifyManager({ manager: name, rest, dirs, depth });
    // A path-prefixed manager (`./tools/npm`) is repository code that only carries the manager's name.
    return first.includes('/') ? { ...withoutAllowedGlobal(facts), runsOther: true } : facts;
  }
  if (BINARY_RUNNERS.has(name)) return classifyExec({ rest, dirs, depth, runner: name });
  if (name === 'changeset' || name === 'changesets' || CHANGESETS_CLI.test(first)) {
    const publishes = isPublishWord(firstWord(rest) ?? '');
    return { ...noFacts(), publishes, livePublishes: publishes, runsOther: true };
  }
  if (PUBLISH_BINARIES.has(name)) {
    // A dry run or preview publishes nothing; any other form does.
    const dry = isDryRun({ words: rest, flags: DRY_RUN_FLAGS });
    return { ...noFacts(), publishes: !dry, livePublishes: !dry, runsOther: true };
  }
  if (DASH_DASH_WRAPPERS.has(name)) return alwaysRuns(afterDashDash(rest));
  if (name === 'docker' || name === 'podman') return alwaysRuns(dockerCommand(rest));
  if (name === 'su' || name === 'script' || name === 'nix')
    return alwaysRuns(afterCommandFlag(rest));
  if (name === 'command' && (rest[0] === '-v' || rest[0] === '-V')) return noFacts();
  // `eval` runs text built at run time, which the check cannot read; its quoted strings are read as well.
  if (name === 'eval') return { ...noFacts(), runsCode: true, runsOther: true };
  if (name === 'corepack' && COREPACK_FETCH_SUBCOMMANDS.has(rest[0] ?? ''))
    return { ...noFacts(), runsCode: true, runsOther: true };
  if (name === 'corepack' && rest[0] === 'enable' && !first.includes('/'))
    return { ...noFacts(), runsOther: true, allowedGlobal: true };
  if (WRAPPER_VALUE_FLAGS.has(name) || name === 'corepack') {
    const next = wrappedCommand({ name, rest });
    if (next.length === 0) return { ...noFacts(), runsOther: !WRAPPERS_INERT_ALONE.has(name) };
    const facts = inner(next);
    // `env NAME=value npm install -g npm@x` sets a variable the check cannot read (for example a registry).
    const assigns = next[0] !== 'corepack' && rest.some((token) => ASSIGNMENT.test(token));
    // `corepack <manager> ...` runs the manager corepack pins, which is not the manager as written.
    return ARGUMENT_ADDING_WRAPPERS.has(name) || name === 'corepack' || assigns
      ? withoutAllowedGlobal(facts)
      : facts;
  }
  if (SHELL_NAMES.has(name)) {
    const command = shellCommandString(rest);
    // `bash script.sh` runs a file the check cannot read; `bash -c "<text>"` is read as that text.
    return command.length === 0 ? { ...noFacts(), runsOther: true } : inner(command);
  }
  if (name === 'find') return withoutAllowedGlobal(inner(findExecCommand(rest)));
  if (name === 'nx') {
    // Nx's documented publish form is `nx release publish`; its flags are skipped to reach the words.
    const [verb, action] = rest.filter((token) => !token.startsWith('-'));
    const publishes = verb === 'release' && action === 'publish';
    return {
      ...noFacts(),
      publishes,
      livePublishes: publishes && !isDryRun({ words: rest }),
      runsOther: true
    };
  }
  if (name === 'node') {
    const runs = !runsOwnActionScript(rest) && !onlyReportsVersion(rest);
    return { ...noFacts(), runsCode: runs, runsOther: runs };
  }
  if (name === 'make') return { ...noFacts(), runsCode: true, runsOther: true };
  // Anything else is code until proven inert: an unknown tool, a path, a variable or an expression.
  return { ...noFacts(), runsOther: first.includes('/') || !INERT_COMMANDS.has(first) };
};

/**
 * Stands in for a composite action's own directory in its shell text, so a
 * script the action ships can be told from a script of the repository that runs
 * it. Control characters are removed from input first, so it cannot be typed.
 */
const ACTION_PATH_MARK = '\u0001ACTIONPATH\u0001';
const CONTROL_MARK = /\u0001/g;

/** `node <script>` where the script sits inside the action's own directory (and does not climb out of it). */
const runsOwnActionScript = (rest: string[]): boolean => {
  const script = firstWord(rest);
  return script !== undefined && script.startsWith(ACTION_PATH_MARK) && !script.includes('..');
};

const CHANGESETS_CLI = /^@changesets\/cli(?:@\S*)?$/;

/** `node --version` and the like print a string and run no repository code. */
const onlyReportsVersion = (rest: string[]): boolean =>
  rest.length === 1 && ['--version', '-v', '--help', '-h'].includes(rest[0] ?? '');

/** Install-style subcommands that add to the repository's dependencies, so their lifecycle hooks can run. */
const INSTALL_SUBCOMMANDS = new Set(['install', 'i', 'ci', 'add', 'install-test', 'it']);
const TEST_SUBCOMMANDS = new Set(['test', 't', 'install-test', 'it']);
/**
 * `rebuild` runs the install lifecycle scripts of every workspace package, like an install, and does not
 * honour the `--ignore-scripts` of an earlier install: `npm install --ignore-scripts && npm rebuild` runs them.
 */
/** The installs that add dependencies and nothing else; `install-test` also runs the tests. */
const CONFINED_INSTALLS = new Set(['install', 'i', 'ci', 'add']);
const REBUILD_SUBCOMMANDS = new Set(['rebuild', 'rb']);

const firstWord = (tokens: string[]): string | undefined => tokens.find((t) => !t.startsWith('-'));

/** `<runner> [flags] <command ...>`: runs another command, which is repository code unless it only publishes. */
const classifyExec = ({
  rest,
  dirs,
  depth,
  runner
}: {
  rest: string[];
  dirs: string[];
  depth: number;
  /** Set when this runner fetches from the registry; unset for `pnpm exec`, which resolves from the lockfile. */
  runner?: string;
}): ShellFacts => {
  const own = runner === undefined ? [] : [runner];
  let index = 0;
  while (index < rest.length) {
    const token = rest[index] ?? '';
    if (token === '--') {
      index += 1;
      break;
    }
    if (!token.startsWith('-')) break;
    index += token === '--package' || token === '-p' ? 2 : 1;
  }
  const inner = rest.slice(index);
  if (inner.length === 0)
    return { ...noFacts(), runsCode: true, runsOther: true, registryRunners: own };
  const facts = classify({ words: inner, dirs, depth: depth + 1 });
  return {
    publishes: facts.publishes,
    livePublishes: facts.livePublishes,
    fileWrites: [],
    runsCode: !facts.publishes || facts.tooDeep === true,
    runsOther: true,
    runsOtherCode: false,
    scripts: facts.scripts,
    registryRunners: [...own, ...facts.registryRunners],
    runnerSites: [],
    npmUpgrades: [],
    ...(facts.tooDeep ? { tooDeep: true } : {})
  };
};

const classifyManager = (params: {
  manager: string;
  rest: string[];
  dirs: string[];
  depth: number;
}): ShellFacts => {
  const facts = classifyManagerWords(params);
  return {
    ...facts,
    livePublishes: facts.publishes && !isDryRun({ words: params.rest })
  };
};

const classifyManagerWords = ({
  manager,
  rest,
  dirs,
  depth
}: {
  manager: string;
  rest: string[];
  dirs: string[];
  depth: number;
}): ShellFacts => {
  // Every package-manager command may run code; only a confined install (and `config get`) clears it below.
  const facts: ShellFacts = { ...noFacts(), runsOther: true };
  const flagDirs: string[] = [];
  const filters: string[] = [];
  const unmodelled: string[] = [];
  let rootAdded = false;
  let recursive = false;
  let ifPresent = false;
  let wide = false;
  /** Past `--` every word belongs to the command the manager runs, so none of it selects packages or sets a flag of the manager's. */
  let pastDashes = false;
  const words: string[] = [];
  let global = false;
  let ignoreScripts = false;
  let ignorePnpmfile = false;
  let pnpmfileOverridden = false;
  let overridden = false;
  let subIndex = -1;
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index] ?? '';
    if (token === '--' && words.length > 0) {
      pastDashes = true;
      continue;
    }
    if (token.startsWith('-') && pastDashes) {
      // An argument for the script: not a selection, a directory or `--if-present`. A word that follows is still a word.
      if (IGNORE_SCRIPTS_FLAG.test(token)) ignoreScripts = true;
      if (IGNORE_SCRIPTS_OVERRIDE_FLAG.test(token)) overridden = true;
      continue;
    }
    if (token.startsWith('-')) {
      const [flag = '', inline] = token.split('=', 2);
      if (WIDE_FLAGS.has(flag) || (flag === '-w' && manager === 'npm') || flag === '--workspace')
        wide = true;
      if (IGNORE_SCRIPTS_FLAG.test(token)) ignoreScripts = true;
      if (IGNORE_SCRIPTS_OVERRIDE_FLAG.test(token)) overridden = true;
      if (IGNORE_PNPMFILE_FLAG.test(token)) ignorePnpmfile = true;
      if (IGNORE_PNPMFILE_OVERRIDE_FLAG.test(token)) pnpmfileOverridden = true;
      // `--ignore-scripts false` as two words turns the flag off in npm and pnpm; a value that is not a
      // plain word (`$X`, a substitution) is not known to be `true`, so it is read too.
      if (token === '--ignore-pnpmfile') {
        const next = rest[index + 1] ?? '';
        if (IGNORE_SCRIPTS_OFF_VALUE.test(next) || isShellBuilt(next)) pnpmfileOverridden = true;
      }
      if (token === '--ignore-scripts') {
        const next = rest[index + 1] ?? '';
        if (IGNORE_SCRIPTS_OFF_VALUE.test(next) || isShellBuilt(next)) overridden = true;
      }
      if (flag === '-g' || flag === '--global' || (flag === '--location' && inline === 'global'))
        global = true;
      let value = inline;
      if (inline === undefined && flagTakesValue({ manager, flag })) {
        value = rest[index + 1];
        index += 1;
      }
      if (DIR_FLAGS.has(flag) && value !== undefined) flagDirs.push(value);
      if (manager === 'pnpm') {
        if ((flag === '--filter' || flag === '-F') && value !== undefined)
          filters.push(unquote(value));
        if (flag === '-r' || flag === '--recursive') recursive = true;
        // Forms that pick packages in ways the check does not model: every package is read.
        if (flag === '--filter-prod' || flag === '-w' || flag === '--workspace-root')
          unmodelled.push(token);
      }
      if (manager === 'npm' && (flag === '--workspace' || flag === '-w') && value !== undefined)
        filters.push(unquote(value));
      if ((manager === 'npm' || manager === 'pnpm') && INCLUDE_ROOT_SETTING.test(token))
        rootAdded = true;
      if (flag === '--if-present') ifPresent = true;
      continue;
    }
    // A function's forwarded arguments (`pnpm "$@" install`) are the caller's flags, not a subcommand.
    if (/^["']?\$[@*]["']?$/.test(token)) continue;
    if (words.length === 0) subIndex = index;
    words.push(token);
  }
  const [rawSub, second, third] = words;
  const sub = rawSub !== undefined && manager === 'npm' ? canonicalNpmSub(rawSub) : rawSub;
  // An install that says both "ignore scripts" and "do not" is read: it is not known which one wins.
  if (overridden) ignoreScripts = false;
  const where = [...flagDirs, ...dirs];
  // Which workspace packages a script reference names, kept apart from `wide` so the lookup can resolve it.
  // `--if-present` is carried as `ifPresent`: it makes a script optional only where the lookup is exact.
  const selection: Pick<
    ScriptRef,
    'filters' | 'recursive' | 'filterKind' | 'unmodelled' | 'rootAdded'
  > = {
    ...(filters.length > 0 ? { filters } : {}),
    ...(filters.length > 0 && manager === 'npm' ? { filterKind: 'npm' as const } : {}),
    ...(recursive ? { recursive } : {}),
    ...(unmodelled.length > 0 ? { unmodelled } : {}),
    ...(rootAdded ? { rootAdded } : {})
  };
  const isPublish = publishWordTest(manager);
  if (sub === undefined) {
    // A bare `yarn` installs dependencies, and with them runs the lifecycle scripts of every workspace package.
    facts.runsCode = manager === 'yarn';
    // Yarn runs the repository's own `yarnPath` release and plugins on every command, so it is never confined.
    facts.runsOther = true;
    if (manager === 'yarn' && !ignoreScripts)
      for (const name of ['install', 'prepare'])
        facts.scripts.push({ name, optional: true, dirs: where, wide: true });
    return facts;
  }
  if (sub === 'foreach' || sub === 'workspaces') wide = true;
  // `lerna run <script>` runs the script in every package that defines it; a lerna root usually defines none.
  if (manager === 'lerna' && sub === 'run') wide = true;
  // `npm config get` and `list` only read settings; any other form (`set`, in any flag order) can write the token to a file.
  if (sub === 'config' && (manager === 'npm' || manager === 'pnpm')) {
    facts.runsOther = !['get', 'list', 'ls'].includes(second ?? '');
    return facts;
  }
  if (isPublish(sub)) {
    facts.publishes = true;
    return facts;
  }
  if (WRAPPING_SUBCOMMANDS.has(sub) && words.slice(1).some(isPublish)) {
    facts.publishes = true;
    return facts;
  }
  if (RUN_SUBCOMMANDS.has(sub)) {
    if (second !== undefined) {
      facts.scripts.push({
        name: second,
        dirs: where,
        wide,
        ...selection,
        ...(ifPresent ? { ifPresent } : {})
      });
      facts.runsCode = CODE_SCRIPTS.test(second);
    }
    return facts;
  }
  if (sub === 'workspace' && second !== undefined && third !== undefined) {
    // `yarn workspace <package> <script>` and `yarn workspace <package> run <script>` run in that package.
    const script = third === 'run' ? words[3] : third;
    if (script !== undefined) {
      // Without `run` the word may be a package binary (`yarn workspace infra cdk deploy`), as with `yarn <word>`.
      const bare = third !== 'run';
      facts.scripts.push({
        name: script,
        dirs: where,
        wide: true,
        filters: [unquote(second)],
        filterKind: 'yarn',
        ...(bare ? { bare } : {})
      });
      facts.runsCode = CODE_SCRIPTS.test(script);
      if (bare) {
        const ran = classify({ words: words.slice(2), dirs: where, depth: depth + 1 });
        if (ran.publishes) facts.publishes = true;
        facts.registryRunners.push(...ran.registryRunners);
        if (ran.tooDeep) {
          facts.tooDeep = true;
          facts.runsCode = true;
        }
      }
    }
    return facts;
  }
  const creator = registryRunner({
    manager,
    sub,
    ...(second === undefined ? {} : { arg: second })
  });
  if (creator !== undefined && (sub === 'create' || sub === 'init')) {
    facts.runsCode = true;
    facts.registryRunners.push(creator);
    return facts;
  }
  if (EXEC_SUBCOMMANDS.has(sub) || (manager === 'npm' && sub === 'exe')) {
    const runner = registryRunner({ manager, sub });
    return classifyExec({
      rest: rest.slice(subIndex + 1),
      dirs: where,
      depth,
      ...(runner === undefined ? {} : { runner })
    });
  }
  // `yarn global add <package>` installs a package and runs its lifecycle scripts.
  if (sub === 'global') {
    facts.runsCode = true;
    return facts;
  }
  // `pnpm fetch` downloads the lockfile's packages to the store ahead of an install.
  if (manager === 'pnpm' && sub === 'fetch') {
    facts.runsCode = true;
    return facts;
  }
  // `pnpm self-update` and `pnpm env use|add` download a pnpm or a Node the repository did not vouch for.
  if (
    manager === 'pnpm' &&
    (sub === 'self-update' || (sub === 'env' && (second === 'use' || second === 'add')))
  ) {
    facts.runsCode = true;
    return facts;
  }
  // `npm link` installs the working directory's package globally, which runs its lifecycle scripts.
  if (manager === 'npm' && (sub === 'link' || sub === 'ln') && !ignoreScripts) {
    facts.runsCode = true;
    return facts;
  }
  if (global && GLOBAL_CHANGE_SUBCOMMANDS.has(sub)) {
    if (manager === 'npm' && rest.some((word) => /^npm(?:@|$)/.test(word)))
      facts.npmUpgradeAttempt = true;
    if (manager === 'npm' && isExactNpmSelfUpgrade(rest)) {
      facts.allowedGlobal = true;
      facts.npmSelfUpgrade = true;
    }
    // Any other global install runs the installed package's own lifecycle scripts.
    else facts.runsCode = true;
    return facts;
  }
  if (CODE_SUBCOMMANDS.has(sub) || CODE_SCRIPTS.test(sub)) {
    facts.runsCode = true;
    // An install that reads neither lifecycle scripts nor (for pnpm) the pnpmfile cannot reach the token.
    // Only npm and pnpm are known to honour that; any other manager is never confined.
    if (
      CONFINED_INSTALLS.has(sub) &&
      ignoreScripts &&
      (manager === 'npm' || (manager === 'pnpm' && ignorePnpmfile && !pnpmfileOverridden))
    )
      facts.runsOther = false;
    const hooks = [
      ...(TEST_SUBCOMMANDS.has(sub) ? ['test'] : []),
      // `--ignore-scripts` (or its environment form) means the install runs no lifecycle script at all.
      ...((INSTALL_SUBCOMMANDS.has(sub) || REBUILD_SUBCOMMANDS.has(sub)) && !ignoreScripts
        ? ['install', 'prepare']
        : []),
      ...(!INSTALL_SUBCOMMANDS.has(sub) &&
      !TEST_SUBCOMMANDS.has(sub) &&
      !REBUILD_SUBCOMMANDS.has(sub) &&
      manager !== 'npm'
        ? [sub]
        : [])
    ];
    // A root install runs the install-time scripts (`preinstall`, `install`, `postinstall`, `prepare`) of
    // every workspace package, not only the root's, so those lookups are wide.
    for (const name of hooks)
      facts.scripts.push({
        name,
        optional: true,
        dirs: where,
        wide: wide || INSTALL_SUBCOMMANDS.has(sub) || REBUILD_SUBCOMMANDS.has(sub),
        // An install reads every package's lifecycle scripts whatever it selects, so only a script run by name is narrowed.
        ...(INSTALL_SUBCOMMANDS.has(sub) || REBUILD_SUBCOMMANDS.has(sub) ? {} : selection)
      });
    return facts;
  }
  const known = BUILTIN_COMMANDS.has(sub) || RUN_SUBCOMMANDS.has(sub) || EXEC_SUBCOMMANDS.has(sub);
  // npm and lerna take no bare script or binary name, so a word before `publish` can only be the
  // value of a flag this parser does not know (`npm --tag beta publish`); `publish` still publishes.
  if (!known && (manager === 'npm' || manager === 'lerna') && words.some(isPublish)) {
    facts.publishes = true;
    return facts;
  }
  // `pnpm <script>` and `yarn <script>` run a package script by name, or a package binary of that
  // name; `pnpm wrangler publish` publishes with wrangler, not with the package manager.
  if ((manager === 'pnpm' || manager === 'yarn') && !BUILTIN_COMMANDS.has(sub)) {
    facts.scripts.push({
      name: sub,
      dirs: where,
      wide,
      bare: true,
      ...selection,
      ...(ifPresent ? { ifPresent } : {})
    });
    const ran = classify({ words, dirs: where, depth: depth + 1 });
    if (ran.publishes) facts.publishes = true;
    facts.registryRunners.push(...ran.registryRunners);
    if (ran.tooDeep) {
      facts.tooDeep = true;
      facts.runsCode = true;
    }
  }
  return facts;
};

/**
 * True when `pnpm install <args>` is a confined install: scripts and the pnpmfile are off and nothing
 * later switches either back on. This is the same test a `run:` line gets, applied to the argument list
 * of `pnpm/action-setup`'s `run_install`, so the two cannot disagree on an override spelling.
 */
export const pnpmInstallIsConfined = (args: string[]): boolean =>
  !classifyManagerWords({ manager: 'pnpm', rest: ['install', ...args], dirs: [], depth: 0 })
    .runsOther;

/** A heredoc whose body has not been read yet: its delimiter, and whether the receiving command runs the body as a script. */
interface PendingHeredoc {
  word: string;
  executes: boolean;
}

const HEREDOC_OPERATOR = /<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([A-Za-z0-9_.-]+))/y;
const SHELL_RECEIVER = /^\s*(?:sudo\s+)?(?:bash|sh|zsh|dash|ksh)(?![\w-])/;
const PIPED_TO_SHELL = /\|\s*(?:sudo\s+)?(?:bash|sh|zsh|dash|ksh)(?![\w-])/;
/** Substitutions nested deeper than this are kept as one piece of text rather than split further. */
const MAX_SPLIT_DEPTH = 8;

/** Index just past the `)` that closes a `$(` opened before `start`, counting nested parentheses. */
const closeParen = (text: string, start: number): number => {
  let depth = 1;
  for (let at = start; at < text.length; at += 1) {
    const char = text[at];
    if (char === '\\') at += 1;
    else if (char === '(') depth += 1;
    else if (char === ')' && --depth === 0) return at + 1;
  }
  return text.length;
};

interface SplitResult {
  segments: string[];
  /** Index of a quote that is never closed, so the caller can read it as a plain character and split again. */
  unbalancedAt?: number;
}

const splitOnce = ({
  text,
  prose,
  literal,
  depth
}: {
  text: string;
  prose: boolean;
  literal: ReadonlySet<number>;
  depth: number;
}): SplitResult => {
  const segments: string[] = [];
  const heredocs: PendingHeredoc[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;
  let quoteAt = -1;
  let lineStart = 0;
  /** Open parentheses: a subshell that starts a command, or a command substitution. */
  const parens: Array<'subshell' | 'substitution'> = [];
  const push = (): void => {
    if (current.trim() !== '') segments.push(current);
    current = '';
  };
  /** Substitutions inside double quotes still run, so their text is read as commands of its own. */
  const nested = (inner: string): void => {
    if (depth >= MAX_SPLIT_DEPTH) segments.push(inner);
    else segments.push(...splitSegments({ text: inner, prose, depth: depth + 1 }));
  };
  let at = 0;
  while (at < text.length) {
    const char = text[at] ?? '';
    if (quote === "'") {
      current += char;
      if (char === "'") quote = undefined;
      at += 1;
      continue;
    }
    if (quote === '"') {
      if (char === '\\') {
        current += char + (text[at + 1] ?? '');
        at += 2;
      } else if (char === '"') {
        quote = undefined;
        current += char;
        at += 1;
      } else if (char === '`') {
        const close = text.indexOf('`', at + 1);
        const stop = close < 0 ? text.length : close;
        nested(text.slice(at + 1, stop));
        current += text.slice(at, stop + 1);
        at = stop + 1;
      } else if (char === '$' && text[at + 1] === '(') {
        const stop = closeParen(text, at + 2);
        nested(text.slice(at + 2, Math.max(at + 2, stop - 1)));
        current += text.slice(at, stop);
        at = stop;
      } else {
        current += char;
        at += 1;
      }
      continue;
    }
    if (char === '\\') {
      current += char + (text[at + 1] ?? '');
      at += 2;
      continue;
    }
    if ((char === '"' || char === "'") && !literal.has(at)) {
      quote = char;
      quoteAt = at;
      current += char;
      at += 1;
      continue;
    }
    if (char === '\n') {
      const line = text.slice(lineStart, at);
      const piped = PIPED_TO_SHELL.test(line);
      push();
      at += 1;
      lineStart = at;
      // Heredoc bodies are text. A body handed to a shell is a script, so it is read as commands.
      for (const heredoc of heredocs.splice(0)) {
        const body: string[] = [];
        while (at < text.length) {
          const end = text.indexOf('\n', at);
          const next = end < 0 ? text.length : end;
          const bodyLine = text.slice(at, next);
          at = Math.min(text.length, next + 1);
          if (bodyLine.trim() === heredoc.word) break;
          body.push(bodyLine);
        }
        lineStart = at;
        if (heredoc.executes || piped) nested(body.join('\n'));
      }
      continue;
    }
    if (char === '<' && text[at + 1] === '<' && text[at + 2] !== '<' && text[at - 1] !== '<') {
      HEREDOC_OPERATOR.lastIndex = at;
      const match = HEREDOC_OPERATOR.exec(text);
      if (match !== null) {
        heredocs.push({
          word: match[2] ?? match[3] ?? match[4] ?? '',
          executes: SHELL_RECEIVER.test(current)
        });
        current += match[0];
        at += match[0].length;
        continue;
      }
    }
    if (char === '`' && !prose) {
      push();
      at += 1;
      continue;
    }
    if ((char === '$' || char === '<' || char === '>') && text[at + 1] === '(') {
      push();
      parens.push('substitution');
      at += 2;
      continue;
    }
    // A `(` that begins a command opens a subshell; its closing parenthesis is kept as a marker segment so a
    // `cd` inside it can be undone there.
    if (char === '(' && !prose && current.trim() === '') {
      parens.push('subshell');
      current += char;
      at += 1;
      continue;
    }
    if (char === ')') {
      push();
      if (parens.pop() === 'subshell') segments.push(SUBSHELL_END);
      at += 1;
      continue;
    }
    if (char === ';') {
      push();
      at += 1;
      continue;
    }
    if (char === '&') {
      const next = text[at + 1];
      // `2>&1`, `>&2` and `&>file` are redirections, not a command separator.
      if (next !== '&' && (text[at - 1] === '>' || text[at - 1] === '<' || next === '>')) {
        current += char;
        at += 1;
        continue;
      }
      push();
      at += next === '&' ? 2 : 1;
      continue;
    }
    if (char === '|') {
      push();
      at += text[at + 1] === '|' || text[at + 1] === '&' ? 2 : 1;
      continue;
    }
    current += char;
    at += 1;
  }
  push();
  return quote === undefined ? { segments } : { segments, unbalancedAt: quoteAt };
};

/**
 * Splits shell text into commands at newlines and the usual command separators (`;`, `&`, `&&`, `|`,
 * `||`, `|&`, `$(`, `)`, a backtick). A separator inside single or double quotes does not split, and a
 * heredoc body is text, not commands. An apostrophe that is never closed (prose such as `don't`) is read
 * as a plain character and the text is split again, so one stray quote cannot hide the rest of the text.
 * `prose` leaves backticks alone: in a sentence they mark code, not a command substitution.
 */
const splitSegments = ({
  text,
  prose,
  depth = 0
}: {
  text: string;
  prose: boolean;
  depth?: number;
}): string[] => {
  const literal = new Set<number>();
  let result = splitOnce({ text, prose, literal, depth });
  for (let attempt = 0; attempt < 3 && result.unbalancedAt !== undefined; attempt += 1) {
    literal.add(result.unbalancedAt);
    result = splitOnce({ text, prose, literal, depth });
  }
  return result.segments;
};

/** The contents of each quoted string in a command, for commands that take their own command as a string. */
const quotedStrings = (segment: string): string[] => {
  const found: string[] = [];
  let at = 0;
  while (at < segment.length) {
    const char = segment[at];
    if (char === '\\') {
      at += 2;
      continue;
    }
    if (char !== '"' && char !== "'") {
      at += 1;
      continue;
    }
    let end = at + 1;
    while (end < segment.length && segment[end] !== char)
      end += char === '"' && segment[end] === '\\' ? 2 : 1;
    const inner = segment.slice(at + 1, Math.min(end, segment.length));
    found.push(char === '"' ? inner.replace(/\\(["\\$`])/g, '$1') : inner);
    at = end + 1;
  }
  return found;
};

/** True when a word before the first quoted string names a command that runs a string as shell. */
const takesCommandStrings = (segment: string): boolean => {
  for (const token of segment.trim().split(/\s+/)) {
    if (token.startsWith('"') || token.startsWith("'")) return false;
    if (STRING_RUNNERS.has(stripVersion(basename(token)))) return true;
  }
  return false;
};

const HARMLESS_REDIRECT_TARGET = /^\$\{?GITHUB_STEP_SUMMARY\}?$|^\/dev\/(?:null|stderr|stdout)$/;

/**
 * The files an unquoted `>`, `>>`, `>|` or `&>` in the command writes to, other than `/dev/null`,
 * stderr, stdout or the step summary. A descriptor copy (`2>&1`) and a process substitution (`>(`) are not files.
 */
const redirectTargets = (segment: string): string[] => {
  const targets: string[] = [];
  let quote = '';
  for (let at = 0; at < segment.length; at += 1) {
    const char = segment[at] ?? '';
    if (quote !== '') {
      if (char === '\\' && quote === '"') at += 1;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '\\') at += 1;
    else if (char === '"' || char === "'") quote = char;
    else if (char === '>') {
      let end = at + 1;
      if (segment[end] === '>' || segment[end] === '|') end += 1;
      if (segment[end] === '(') {
        at = end;
        continue;
      }
      if (segment[end] === '&') {
        // `>&2` and `>&-` copy or close a descriptor; `>& file` and `>&file` write stdout and stderr to a file.
        let probe = end + 1;
        while (segment[probe] === ' ' || segment[probe] === '\t') probe += 1;
        let word = '';
        while (probe < segment.length && !/\s/.test(segment[probe] ?? '')) word += segment[probe++];
        if (/^(?:\d+-?|-)$/.test(word)) {
          at = end;
          continue;
        }
        end += 1;
      }
      while (segment[end] === ' ' || segment[end] === '\t') end += 1;
      let target = '';
      while (end < segment.length && !/\s/.test(segment[end] ?? '')) target += segment[end++];
      if (!HARMLESS_REDIRECT_TARGET.test(unquote(target))) targets.push(unquote(target));
      at = end;
    }
  }
  return targets;
};

/** Names a text defines as shell functions (`name() {`, `function name`), which are inert where called: their bodies are read as commands. */
const definedFunctions = (text: string): Set<string> => {
  const names = new Set<string>();
  const patterns = [
    /(?:^|[\n;&|{(])[ \t]*(?:function[ \t]+)?([A-Za-z_][\w:.-]*)[ \t]*\([ \t]*\)/g,
    /(?:^|[\n;&|{(])[ \t]*function[ \t]+([A-Za-z_][\w:.-]*)/g
  ];
  for (const pattern of patterns)
    for (const match of text.matchAll(pattern)) {
      const name = match[1] ?? '';
      if (!PACKAGE_MANAGERS.has(name) && !BINARY_RUNNERS.has(name)) names.add(name);
    }
  return names;
};

/** Words that may stand before `trap` without changing that it is the command: wrappers, keywords, `!` and a brace or paren. */
const TRAP_PREFIX = new Set([
  'command',
  'builtin',
  'time',
  'exec',
  'env',
  'nohup',
  '!',
  '{',
  '(',
  ...SHELL_KEYWORDS
]);

/**
 * True when a command is a `trap` whose handler may run code the check does not read. `trap` is found
 * through quoting, a backslash, and wrappers; the handler is inert only when it is `-`, an empty string,
 * a function the text defines, or one whole quoted literal with no substitution or variable (its text is
 * read as commands elsewhere). Anything else fails closed.
 */
const trapHandlerIsRisky = ({
  segment,
  functions
}: {
  segment: string;
  functions: ReadonlySet<string>;
}): boolean => {
  const raw = splitWords(segment.trim());
  const bare = (word: string): string => word.replace(/["'\\]/g, '');
  let at = 0;
  while (at < raw.length) {
    const word = raw[at] ?? '';
    // A `trap` glued to an opening parenthesis or brace (`(trap`) is still the command; the glued form
    // then fails the exact-spelling test below.
    if (bare(word).replace(/^[({]+/, '') === 'trap') break;
    if (!(ASSIGNMENT.test(word) || TRAP_PREFIX.has(bare(word)) || /^[({]/.test(word))) return false;
    at += 1;
  }
  if (at >= raw.length) return false;
  // A `trap` written with quotes or a backslash is not seen by the readers of quoted command strings.
  if (raw[at] !== 'trap') return true;
  // The handler is the next shell word, which may hold spaces inside quotes.
  const readWord = (from: number): string => {
    let out = '';
    let quote = '';
    let i = from;
    while (i < rest.length && /\s/.test(rest[i] ?? '')) i += 1;
    for (; i < rest.length; i += 1) {
      const ch = rest[i] ?? '';
      if (quote === '' && /\s/.test(ch)) break;
      if (quote === '' && (ch === '"' || ch === "'")) quote = ch;
      else if (quote === ch) quote = '';
      else if (ch === '\\' && quote !== "'") {
        out += ch + (rest[i + 1] ?? '');
        i += 1;
        continue;
      }
      out += ch;
    }
    return out;
  };
  const rest = raw.slice(at + 1).join(' ');
  let handler = readWord(0);
  if (handler === '--') handler = readWord(rest.indexOf('--') + 2);
  if (handler === '' || handler === '-' || handler === '-p' || handler === '-l') return false;
  if (functions.has(handler)) return false;
  return !(/^'[^']*'$/.test(handler) || /^"[^"$`\\]*"$/.test(handler));
};

const CASE_OPEN = /(?:^|[;&|\s])case\s.*\sin(?:\s|$)/;
const CASE_CLOSE = /(?:^|[;\s])esac\b/;
const CASE_PATTERN = /^[ \t]*\(?[\w.*?[\]"'$@:/=-]+(?:[ \t]*\|[ \t]*[\w.*?[\]"'$@:/=-]+)*\)[ \t]*/;

/** Drops the `pattern)` label of each `case` arm, so a pattern word is not read as a command. Only inside `case ... esac`. */
const stripCasePatterns = (text: string): string => {
  let depth = 0;
  return text
    .split('\n')
    .map((line) => {
      const labelled = depth > 0 ? line.replace(CASE_PATTERN, '') : line;
      if (CASE_OPEN.test(line)) depth += 1;
      if (CASE_CLOSE.test(line)) depth = Math.max(0, depth - 1);
      return labelled;
    })
    .join('\n');
};

/**
 * Reads normalized shell text command by command. `baseDirs` are the directories
 * the step already runs in (its `working-directory`); a `cd` earlier in the same
 * text adds to them. `prose` is for a text that is mostly a sentence (a pull-request body): its
 * backticks mark code rather than run it.
 */
export const analyzeShell = ({
  text,
  baseDirs = [],
  actionPathVars,
  prose = false,
  depth = 0,
  publishingScript,
  unplacedWhy,
  alsoDirs,
  workspaceIsRoot = true,
  foreignDirs = []
}: {
  text: string;
  baseDirs?: string[];
  /**
   * Directories, relative to this repository's root, where the job checked out another repository. Its
   * package.json files are not in this tree, so a command that moves into one cannot be looked up exactly.
   */
  foreignDirs?: string[];
  /** Set when the directory the text starts in is already not known exactly: every script it names inherits the reason. */
  unplacedWhy?: string;
  /** Directories an enclosing text may have run this one in, read for a publish while `unplacedWhy` is set. */
  alsoDirs?: string[];
  /** `$GITHUB_WORKSPACE` is the repository root; false when a checkout `path` puts the repository below it. */
  workspaceIsRoot?: boolean;
  /**
   * Set only for the steps of a composite action: the names of environment
   * variables the step sets from `github.action_path`. A `node` command whose
   * script is under that path runs the action's own script, not repository code.
   */
  actionPathVars?: string[];
  prose?: boolean;
  depth?: number;
  /** True when a package script named by a command is the publish itself, so running it is not other code. */
  publishingScript?: (ref: ScriptRef) => boolean;
}): ShellFacts => {
  if (depth > MAX_DEPTH) return tooDeepFacts();
  const facts = noFacts();
  // The directories the text runs in, composed from `baseDirs` and every `cd` so far, and why they are not known exactly.
  let where = baseDirs;
  let whereWhy = unplacedWhy;
  /** Every literal `cd` target seen, as written and composed: where a `cd` the check cannot follow may have led. */
  const seen = new Set<string>(alsoDirs ?? []);
  /** The last literal `cd` target as written: where a plain `cd` reading would look, whatever else the check follows. */
  let lastWritten: string | undefined;
  const dirStack: Array<{ where: string[]; why: string | undefined }> = [];
  const subshells: Array<{ where: string[]; why: string | undefined }> = [];
  let source = text.replace(CONTROL_MARK, '');
  if (actionPathVars !== undefined) {
    const names = ['GITHUB_ACTION_PATH', ...actionPathVars].map((n) =>
      n.replace(/[^A-Za-z0-9_]/g, '')
    );
    source = source.replace(/\$\{\{\s*github\.action_path\s*\}\}/g, ACTION_PATH_MARK);
    for (const name of names)
      source = source.replace(
        new RegExp(`\\$(?:\\{${name}\\}|${name}(?![A-Za-z0-9_]))`, 'g'),
        ACTION_PATH_MARK
      );
  }
  const normalized = stripCasePatterns(normalizeShell(source));
  const functions = definedFunctions(normalized);
  const readSegment = (segment: string): void => {
    const { words, prefixed } = commandWords(segment);
    if (words.length === 0) return;
    if (words[0] === 'cd' || words[0] === 'pushd' || words[0] === 'popd') {
      const next = changeDirectory({ words, segment, where, workspaceIsRoot, foreignDirs });
      for (const dir of next.literals) seen.add(dir);
      const [written] = next.literals;
      if (written !== undefined) lastWritten = written;
      if (words[0] === 'pushd') dirStack.push({ where, why: whereWhy });
      if (words[0] === 'popd') {
        const back = dirStack.pop();
        if (back === undefined) whereWhy ??= CD_UNKNOWN;
        else {
          where = back.where;
          whereWhy = back.why;
        }
        return;
      }
      if (next.where === undefined) whereWhy ??= next.why;
      else {
        where = next.where;
        // A `cd` to the workspace root is absolute: whatever an earlier `cd` left unknown no longer matters.
        if (next.reset === true) whereWhy = undefined;
      }
      return;
    }
    const dirs = where;
    const head = (words[0] ?? '').replace(/\(\)?$/, '');
    if (functions.has(head)) return;
    const found = classify({ words, dirs });
    // A directory flag (`--prefix`, `-C`, `--dir`, `--cwd`) that points into another repository's checkout.
    for (const script of found.scripts)
      if (script.dirs.some((dir) => isForeignDirectory({ dir, foreignDirs })))
        script.unplaced ??= FOREIGN_CHECKOUT;
    // A directory the check cannot follow must never read less than a plain `cd` would: the literal targets,
    // the step's own directory and the root are all read for a publish, and only the notice stays inexact.
    if (whereWhy !== undefined)
      for (const script of found.scripts) {
        script.unplaced ??= whereWhy;
        script.dirs = [
          ...new Set([
            ...script.dirs,
            ...(lastWritten === undefined ? [] : [lastWritten]),
            ...baseDirs
          ])
        ];
        script.alsoDirs = [...new Set([...(script.alsoDirs ?? []), ...seen, ...baseDirs, '.'])];
      }
    // A variable set in front of the command (a registry, a config path) is not read, so nothing is allowed.
    if (prefixed && words[0] !== 'corepack') Object.assign(found, withoutAllowedGlobal(found));
    if (found.npmUpgradeAttempt === true)
      found.npmUpgrades.push({ command: segment.trim(), allowed: found.npmSelfUpgrade === true });
    if (trapHandlerIsRisky({ segment, functions })) found.runsOther = true;
    found.runsOtherCode =
      found.runsOther &&
      found.allowedGlobal !== true &&
      !found.publishes &&
      !(
        publishingScript !== undefined &&
        found.scripts.length > 0 &&
        found.scripts.every(publishingScript)
      );
    if (!PACKAGE_MANAGERS.has(stripVersion(basename(head))))
      found.fileWrites.push(...redirectTargets(segment));
    merge(facts, found);
    for (const runner of found.registryRunners) facts.runnerSites.push({ runner, segment });
    if (takesCommandStrings(segment))
      for (const inner of quotedStrings(segment))
        merge(
          facts,
          analyzeShell({
            text: inner,
            baseDirs: dirs,
            prose: false,
            depth: depth + 1,
            workspaceIsRoot,
            foreignDirs,
            ...(whereWhy === undefined ? {} : { unplacedWhy: whereWhy, alsoDirs: [...seen] })
          })
        );
  };
  for (const segment of splitSegments({ text: normalized, prose })) {
    // A subshell's `cd` ends with it: the directory is put back at the closing parenthesis.
    if (segment === SUBSHELL_END) {
      const outer = subshells.pop();
      if (outer !== undefined) {
        where = outer.where;
        whereWhy = outer.why;
      }
      continue;
    }
    if (/^\s*\(/.test(segment)) subshells.push({ where, why: whereWhy });
    readSegment(segment);
  }
  return facts;
};

/** A marker segment that stands for the closing parenthesis of a subshell. */
const SUBSHELL_END = '\u0000)';

/** A `cd` whose target is not a plain path (`cd -`, `cd "$DIR"`, no argument): every candidate directory is still read. */
export const CD_UNKNOWN = 'a cd the check cannot follow exactly';
/** A `cd` in a condition or loop: it may not have run, so an inner script's absence is not judged from the directories read. */
const CD_CONDITIONAL = 'a cd in a condition or loop, which may not have run';
const FOREIGN_CHECKOUT = "another repository's checkout";

/** True when `dir` is, or lies under, a directory where the job checked out another repository. */
const isForeignDirectory = ({
  dir,
  foreignDirs
}: {
  dir: string;
  foreignDirs: string[];
}): boolean => {
  if (foreignDirs.length === 0) return false;
  const rooted = WORKSPACE_ROOT.exec(dir);
  const normal = posix.normalize(rooted === null ? dir : (rooted[1] ?? '.'));
  return foreignDirs.some((foreign) => normal === foreign || normal.startsWith(`${foreign}/`));
};
/** A command that only runs when an earlier one succeeded or a loop body: a `cd` there may or may not have happened. */
const CONDITIONAL_HEADS = new Set(['if', 'elif', 'then', 'else', 'do', 'while', 'until']);

/**
 * The directories after `cd <dir>` (or `pushd <dir>`) from `where`, composed with the directory it
 * starts in, or the reason they are not known: no argument, `-`, a variable, `~`, a pattern, an absolute
 * path, a `cd` inside a condition or loop, or one that leaves the repository.
 */
const changeDirectory = ({
  words,
  segment,
  where,
  workspaceIsRoot,
  foreignDirs
}: {
  words: string[];
  segment: string;
  where: string[];
  workspaceIsRoot: boolean;
  foreignDirs: string[];
}): {
  where?: string[];
  why?: string;
  /** The `cd` names the workspace root, so the directory is known whatever came before. */
  reset?: boolean;
  /** Every directory the literal target names (as written and composed), even when the `cd` is not followed. */
  literals: string[];
} => {
  if (words[0] === 'popd') return { why: CD_UNKNOWN, literals: [] };
  const first =
    segment
      .trim()
      .replace(/^[({]+\s*/, '')
      .split(/\s+/)[0] ?? '';
  const conditional = CONDITIONAL_HEADS.has(first);
  const args = withoutRedirections(words.slice(1)).filter(
    (word) => word !== '--' && !/^-[PLe@]+$/.test(word)
  );
  const [target, ...extra] = args;
  if (target === undefined || extra.length > 0 || target === '-')
    return { why: CD_UNKNOWN, literals: [] };
  const rooted = WORKSPACE_ROOT.exec(target);
  const plain = rooted === null ? target : (rooted[1] ?? '.');
  if (/[$`~*?[\]{}\\]/.test(plain) || posix.isAbsolute(plain))
    return { why: CD_UNKNOWN, literals: [] };
  // `$GITHUB_WORKSPACE` is the repository root unless a checkout path moved the repository below it.
  if (rooted !== null && !workspaceIsRoot) return { why: CD_UNKNOWN, literals: [] };
  const bases = rooted !== null ? ['.'] : where.length === 0 ? ['.'] : where;
  const composed = bases.map((dir) => posix.normalize(posix.join(dir, plain)));
  if (composed.some((dir) => dir === '..' || dir.startsWith('../')))
    return { why: CD_UNKNOWN, literals: [] };
  const literals = [...new Set([posix.normalize(plain), ...composed])];
  // Another repository's package.json files are not in this tree: the directory is entered but never looked up.
  if (composed.some((dir) => isForeignDirectory({ dir, foreignDirs })))
    return { why: FOREIGN_CHECKOUT, literals };
  // A `cd` in a condition or loop may or may not have happened: its target is read, but not followed.
  if (conditional) return { why: CD_CONDITIONAL, literals };
  return { where: composed, literals, ...(rooted === null ? {} : { reset: true }) };
};

/** `$GITHUB_WORKSPACE`, `${GITHUB_WORKSPACE}` or `${{ github.workspace }}`, with an optional path below it. */
const WORKSPACE_ROOT =
  /^(?:\$\{\{\s*github\.workspace\s*\}\}|\$GITHUB_WORKSPACE(?![A-Za-z0-9_])|\$\{GITHUB_WORKSPACE\})(?:\/+(.*))?$/;

/** Words of a `cd` without its redirections (`> /dev/null`, `2>&1`, `&>file`), whose targets are not directories. */
const withoutRedirections = (args: string[]): string[] => {
  const kept: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index] ?? '';
    const redirect = /^(?:[0-9]*|&)(?:>>?|<|>&|>\|)(.*)$/.exec(word);
    if (redirect === null) kept.push(word);
    // An operator given as its own word takes the next word as its target.
    else if ((redirect[1] ?? '') === '') index += 1;
  }
  return kept;
};
