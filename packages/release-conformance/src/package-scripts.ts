import { readdirSync } from 'node:fs';
import { join, posix } from 'node:path';

import { parse } from 'yaml';

import type { ScriptRef } from './shell-commands.ts';

import { readRegularFile } from './safe-read.ts';
import { INCLUDE_ROOT_SETTING } from './shell-commands.ts';

const MAX_PACKAGE_JSON_BYTES = 1_000_000;
const MAX_WORKSPACE_YAML_BYTES = 1_000_000;
const MAX_WALK_DEPTH = 5;
const MAX_WALK_DIRECTORIES = 400;
/** Directories one workspace glob may visit before the check stops resolving it. */
const MAX_GLOB_VISITS = 2000;
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git']);

export interface ScriptLookup {
  /** True when at least one package.json the checker read defines the script. */
  defined: boolean;
  /** Bodies of the script and of its `pre`/`post` hooks, from every package.json that defines it. */
  bodies: string[];
  /** The directory each entry of `bodies` was read from. */
  bodyDirs: string[];
  /**
   * For each entry of `bodies`, whether it was read from a directory the reference names directly (not only
   * from one of its `alsoDirs`, which are read in case a `cd` the check could not follow led there).
   */
  primary: boolean[];
  /**
   * True when every directory the reference names is a plain repository-relative path, so an absent
   * script really is absent from where the command runs. False for a directory built from an
   * expression or a variable, or one that leaves the repository: the check cannot say where it runs.
   * Also false for a `--filter` selector the check cannot resolve (an expression, or a dependency graph).
   */
  exact: boolean;
  /** True when the only limit is where the command ran (`ref.unplaced`): every directory it names was read. */
  onlyUnplaced: boolean;
  /** The limit that made the lookup inexact, in words; set exactly when `exact` is false. */
  why?: string;
  /**
   * Set when the selection (`--filter`, `-r`, a workspace flag) was not resolved exactly, and then every
   * package plus the root was read: the selector as written, with "is not resolved exactly".
   */
  selectionWhy?: string;
  /** The selection is the only limit: every package and the root were read in full, so an absent script is absent everywhere. */
  onlySelection: boolean;
}

const PLAIN_PATH = /^[A-Za-z0-9_./@+-]+$/;
const WALK_LIMIT = `the package walk reached its limit (depth ${MAX_WALK_DEPTH}, ${MAX_WALK_DIRECTORIES} directories)`;
const GLOB_CHARACTER = /[*?]/;
const FILTER_FLAG = { pnpm: '--filter', npm: '--workspace', yarn: 'yarn workspace' } as const;

export interface ScriptReader {
  lookup: (ref: ScriptRef) => ScriptLookup;
}

/** A repository-relative directory, or undefined for one that escapes the repository or holds an expression. */
const relativeDirectory = (dir: string): string | undefined => {
  if (dir.includes('${{') || posix.isAbsolute(dir)) return undefined;
  const normal = posix.normalize(dir === '' ? '.' : dir);
  return normal === '..' || normal.startsWith('../') ? undefined : normal;
};

/** `*` matches any run of characters and `?` one; every other character matches itself. Never backtracks past one `*`. */
const wildcard = ({ pattern, text }: { pattern: string; text: string }): boolean => {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    const next = pattern[p];
    if (next === '*') {
      star = p;
      p += 1;
      mark = t;
    } else if (next !== undefined && (next === '?' || next === text[t])) {
      p += 1;
      t += 1;
    } else if (star !== -1) {
      p = star + 1;
      mark += 1;
      t = mark;
    } else {
      return false;
    }
  }
  while (pattern[p] === '*') p += 1;
  return p === pattern.length;
};

/**
 * What a selector may be written as and still be read exactly: a plain package name or a plain relative
 * path. Anything else (a pattern, a graph or changed-file selector, an expression, braces, an
 * exclusion) names packages the check cannot list one by one.
 */
const PLAIN_NAME = /^@?[A-Za-z0-9_.+~-]+(?:\/[A-Za-z0-9_.+~-]+)?$/;
const WORKSPACE_GLOB_CHARACTERS = /^[A-Za-z0-9_.@+/*?-]+$/;
interface PackageFile {
  name?: string;
  scripts: Record<string, string> | undefined;
  /** The `workspaces` globs of an npm or yarn workspace root. */
  workspaces?: string[];
}

interface Workspace {
  /**
   * Every workspace package directory. A declared workspace leaves its root out, as `pnpm -r` does; a
   * tree that declares none is one project, so the root counts.
   */
  packages: string[];
  /** A workspace glob was too large to list, so the list may be short. */
  truncated: boolean;
  /** A workspace glob uses a form the check does not expand (braces, character classes, extglobs), so the list may be short. */
  unexpanded: boolean;
}

const stringList = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item): item is string => typeof item === 'string')
    ? value
    : undefined;

/**
 * Reads `scripts` from the package.json files of a repository tree, read-only:
 * a file that is a link, too large or not valid JSON counts as absent. A script
 * that no readable file defines is reported as not defined, never as harmless.
 */
export const createScriptReader = (root: string): ScriptReader => {
  const cache = new Map<string, PackageFile | undefined>();

  const readPackage = (dir: string): PackageFile | undefined => {
    if (cache.has(dir)) return cache.get(dir);
    let found: PackageFile | undefined;
    try {
      const path = join(root, dir, 'package.json');
      const read = readRegularFile({ path, maxBytes: MAX_PACKAGE_JSON_BYTES });
      if (read.kind === 'text') {
        const doc: unknown = JSON.parse(read.text);
        if (typeof doc === 'object' && doc !== null) {
          let scripts: Record<string, string> | undefined = {};
          if ('scripts' in doc) {
            const raw = doc.scripts;
            if (typeof raw === 'object' && raw !== null) {
              scripts = {};
              for (const [name, body] of Object.entries(raw)) {
                if (typeof body === 'string') scripts[name] = body;
              }
            } else {
              scripts = undefined;
            }
          }
          found = { scripts };
          if ('name' in doc && typeof doc.name === 'string') found.name = doc.name;
          if ('workspaces' in doc) {
            const direct = stringList(doc.workspaces);
            const nested =
              typeof doc.workspaces === 'object' &&
              doc.workspaces !== null &&
              'packages' in doc.workspaces
                ? stringList(doc.workspaces.packages)
                : undefined;
            const globs = direct ?? nested;
            if (globs !== undefined) found.workspaces = globs;
          }
        }
      }
    } catch {
      found = undefined;
    }
    cache.set(dir, found);
    return found;
  };

  const readScripts = (dir: string): Record<string, string> | undefined =>
    readPackage(dir)?.scripts;

  let packageDirs: string[] | undefined;
  /** The walk below stopped at its depth or directory limit, so a package may lie beyond what it listed. */
  let walkCut = false;
  const allPackageDirs = (): string[] => {
    if (packageDirs) return packageDirs;
    const found: string[] = [];
    let visited = 0;
    const walk = (dir: string, depth: number): void => {
      if (visited >= MAX_WALK_DIRECTORIES) {
        walkCut = true;
        return;
      }
      visited += 1;
      if (readScripts(dir) !== undefined) found.push(dir);
      let entries;
      try {
        entries = readdirSync(join(root, dir), { withFileTypes: true });
      } catch {
        return;
      }
      const children = entries
        .filter((entry) => entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name))
        .sort((a, b) => (a.name < b.name ? -1 : 1));
      if (depth >= MAX_WALK_DEPTH) {
        if (children.length > 0) walkCut = true;
        return;
      }
      for (const entry of children) walk(posix.join(dir, entry.name), depth + 1);
    };
    walk('.', 0);
    packageDirs = found;
    return found;
  };

  const subdirectories = (dir: string): string[] => {
    try {
      return readdirSync(join(root, dir), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name))
        .map((entry) => entry.name)
        .sort();
    } catch {
      return [];
    }
  };

  /** The directories under `base` that a glob (`*`, `?`, `**` segments) names; `truncated` when it grew too large to list. */
  const expandGlob = ({
    base,
    glob
  }: {
    base: string;
    glob: string;
  }): { dirs: string[]; truncated: boolean } => {
    const normal = posix.normalize(glob.replace(/\/+$/, '') || '.');
    if (normal === '..' || normal.startsWith('../') || posix.isAbsolute(normal))
      return { dirs: [], truncated: true };
    const segments = normal === '.' ? [] : normal.split('/');
    const found = new Set<string>();
    let visits = 0;
    let truncated = false;
    const go = (dir: string, index: number): void => {
      if (visits >= MAX_GLOB_VISITS) {
        truncated = true;
        return;
      }
      visits += 1;
      const segment = segments[index];
      if (segment === undefined) {
        found.add(dir);
        return;
      }
      if (segment === '**') {
        go(dir, index + 1);
        for (const sub of subdirectories(dir)) go(posix.join(dir, sub), index);
        return;
      }
      if (!GLOB_CHARACTER.test(segment)) {
        if (subdirectories(dir).includes(segment)) go(posix.join(dir, segment), index + 1);
        return;
      }
      for (const sub of subdirectories(dir))
        if (wildcard({ pattern: segment, text: sub })) go(posix.join(dir, sub), index + 1);
    };
    go(base, 0);
    return { dirs: [...found], truncated };
  };

  /** The nearest directory at or above `dir` that declares a workspace, else the repository root. */
  const workspaceRoot = (dirs: string[]): string => {
    let dir = dirs.map(relativeDirectory).find((d) => d !== undefined) ?? '.';
    for (;;) {
      if (declaredPatterns(dir) !== undefined) return dir;
      if (dir === '.') return '.';
      dir = posix.dirname(dir);
    }
  };

  const patternCache = new Map<string, string[] | undefined>();
  /** The workspace globs a directory declares, from pnpm-workspace.yaml or a package.json `workspaces` field. */
  const declaredPatterns = (dir: string): string[] | undefined => {
    if (patternCache.has(dir)) return patternCache.get(dir);
    let patterns: string[] | undefined;
    try {
      const read = readRegularFile({
        path: join(root, dir, 'pnpm-workspace.yaml'),
        maxBytes: MAX_WORKSPACE_YAML_BYTES
      });
      if (read.kind === 'text') {
        const doc: unknown = parse(read.text);
        // Without `packages`, pnpm takes every package.json below the file, which is the undeclared case.
        patterns =
          typeof doc === 'object' && doc !== null && 'packages' in doc
            ? stringList(doc.packages)
            : undefined;
      }
    } catch {
      patterns = undefined;
    }
    patterns ??= readPackage(dir)?.workspaces;
    patternCache.set(dir, patterns);
    return patterns;
  };

  const workspaces = new Map<string, Workspace>();
  /** The packages of the workspace rooted at `base`, from its declared globs; every package.json below it when it declares none. */
  const workspaceOf = (base: string): Workspace => {
    const known = workspaces.get(base);
    if (known !== undefined) return known;
    const patterns = declaredPatterns(base);
    let found: Workspace;
    if (patterns === undefined) {
      found = {
        packages: allPackageDirs().filter(
          (dir) => dir === base || base === '.' || dir.startsWith(`${base}/`)
        ),
        truncated: walkCut,
        unexpanded: false
      };
    } else {
      const included = new Set<string>();
      const excluded = new Set<string>();
      let truncated = false;
      let unexpanded = false;
      for (const raw of patterns) {
        const negated = raw.startsWith('!');
        const glob = negated ? raw.slice(1) : raw;
        if (!WORKSPACE_GLOB_CHARACTERS.test(glob)) unexpanded = true;
        const { dirs, truncated: cut } = expandGlob({ base, glob });
        if (cut) truncated = true;
        for (const dir of dirs) (negated ? excluded : included).add(dir);
      }
      found = {
        packages: [...included]
          .filter((dir) => dir !== base && !excluded.has(dir) && readPackage(dir) !== undefined)
          .sort(),
        truncated,
        unexpanded
      };
    }
    workspaces.set(base, found);
    return found;
  };

  const rootSettingCache = new Map<string, boolean>();
  /**
   * True when the workspace root may be one of the packages `-r` runs in: a setting that adds it is named in
   * `.npmrc`, `pnpm-workspace.yaml` or the root package.json, or one of those files cannot be read. Settings
   * the repository does not hold (a user-level config, the job's environment) are not visible here.
   */
  const rootMayBeIncluded = (base: string): boolean => {
    const known = rootSettingCache.get(base);
    if (known !== undefined) return known;
    let may = false;
    for (const name of ['.npmrc', 'pnpm-workspace.yaml', 'package.json']) {
      try {
        const read = readRegularFile({
          path: join(root, base, name),
          maxBytes: MAX_WORKSPACE_YAML_BYTES
        });
        if (read.kind === 'text' ? INCLUDE_ROOT_SETTING.test(read.text) : read.kind !== 'missing')
          may = true;
      } catch {
        may = true;
      }
    }
    rootSettingCache.set(base, may);
    return may;
  };

  interface Selection {
    /** The packages an exactly resolved selection runs in. */
    dirs: string[];
    /** Set when the selection is not resolved exactly: the selector as written, with "is not resolved exactly". */
    inexact?: string;
    /** Set when the workspace listing itself may be short (a glob too large to list). */
    limit?: string;
    /** Every package of the workspace and its root, read when the selection is not exact. */
    candidates: string[];
  }

  /**
   * The workspace packages a `--filter`, `-r` or workspace-flag reference runs in. A selection is exact only
   * for an exact package name, or an exact path from the directory the command runs in, against a workspace
   * whose globs were all expanded; `-r` is exact only when the workspace root cannot be one of its packages.
   * Anything else (a pattern, a name that matches no package exactly, a selector the check does not model, a
   * selection that only partly matches) is reported in `inexact`, and the caller reads every package.
   */
  const selectedDirs = (ref: ScriptRef): Selection => {
    const base = workspaceRoot(ref.dirs);
    const workspace = workspaceOf(base);
    const candidates = [...new Set([base, ...workspace.packages])];
    const limit = workspace.truncated ? WALK_LIMIT : undefined;
    const result = (partial: { dirs: string[]; inexact?: string }): Selection => ({
      ...partial,
      candidates,
      ...(limit === undefined ? {} : { limit })
    });
    const filters = ref.filters ?? [];
    const unmodelled = ref.unmodelled ?? [];
    const first = unmodelled[0];
    if (first !== undefined)
      return result({ dirs: [], inexact: `${first} is not resolved exactly` });
    if (workspace.unexpanded)
      return result({
        dirs: [],
        inexact: `${filters[0] === undefined ? '-r' : `${FILTER_FLAG[ref.filterKind ?? 'pnpm']} ${filters[0]}`} is not resolved exactly`
      });
    if (filters.length === 0) {
      if (workspace.packages.length === 0 || ref.rootAdded === true || rootMayBeIncluded(base))
        return result({ dirs: [], inexact: '-r is not resolved exactly' });
      return result({ dirs: workspace.packages });
    }
    const kind = ref.filterKind ?? 'pnpm';
    const effective = ref.dirs.length === 0 ? ['.'] : ref.dirs.map(relativeDirectory);
    const picked = new Set<string>();
    for (const raw of filters) {
      const dirs = exactSelector({ raw, kind, effective, candidates, base });
      if (dirs === undefined)
        return result({ dirs: [], inexact: `${FILTER_FLAG[kind]} ${raw} is not resolved exactly` });
      for (const dir of dirs) picked.add(dir);
    }
    return result({ dirs: [...picked] });
  };

  /** The directories one selector names exactly, or undefined when it is not a plain exact name or path. */
  const exactSelector = ({
    raw,
    kind,
    effective,
    candidates,
    base
  }: {
    raw: string;
    kind: 'pnpm' | 'npm' | 'yarn';
    effective: Array<string | undefined>;
    candidates: string[];
    base: string;
  }): string[] | undefined => {
    const value = raw.trim();
    const isPath = kind === 'pnpm' && (value === '.' || /^\.\.?\//.test(value) || value === '..');
    if (isPath) {
      if (!PLAIN_PATH.test(value)) return undefined;
      const found: string[] = [];
      for (const dir of effective) {
        if (dir === undefined) return undefined;
        const target = posix.normalize(posix.join(dir, value.replace(/\/+$/, '') || '.'));
        if (!candidates.includes(target)) return undefined;
        found.push(target);
      }
      return found;
    }
    if (!PLAIN_NAME.test(value)) return undefined;
    // An npm `-w <word>` may name a directory of workspaces as well as a package, so a word that is both is not exact.
    if (kind === 'npm' && subdirectories(base).includes(value)) return undefined;
    const named = candidates.filter((dir) => readPackage(dir)?.name === value);
    return named.length === 0 ? undefined : named;
  };

  const lookup = (ref: ScriptRef): ScriptLookup => {
    const named = ref.dirs.map(relativeDirectory);
    const dirs = new Set<string>();
    /** Why an absent script is not known to be absent: the first limit the lookup ran into. */
    let why = ref.unplaced;
    /** Set when the lookup ran into a limit of its own, apart from where the command ran (`ref.unplaced`). */
    let ownLimit = false;
    let walked = false;
    /** The selector that was not resolved exactly; every package and the root were then read. */
    let selectionWhy: string | undefined;
    /** A limit other than the selection: where the command ran, a directory, the package walk, a workspace listing. */
    let otherLimit = ref.unplaced !== undefined;
    const walkAll = (): void => {
      walked = true;
      for (const dir of allPackageDirs()) dirs.add(dir);
    };
    if (
      (ref.filters?.length ?? 0) > 0 ||
      (ref.unmodelled?.length ?? 0) > 0 ||
      ref.recursive === true
    ) {
      // `--filter` and `-r` name workspace packages, not the directory the command runs in.
      const selected = selectedDirs(ref);
      for (const dir of selected.dirs) dirs.add(dir);
      if (selected.limit !== undefined) {
        why ??= selected.limit;
        ownLimit = true;
        otherLimit = true;
      }
      if (selected.inexact !== undefined) {
        // A selection that is not resolved exactly reads every package and the root, so a publish behind
        // any part of it that did not resolve is not hidden, and the script is absent only if it is absent from all.
        selectionWhy = selected.inexact;
        why ??= selected.inexact;
        ownLimit = true;
        walkAll();
        for (const dir of selected.candidates) dirs.add(dir);
        dirs.add('.');
      }
    } else {
      if (ref.dirs.length === 0) dirs.add('.');
      for (const dir of named) if (dir !== undefined) dirs.add(dir);
      if (ref.wide) walkAll();
    }
    const direct = new Set(dirs);
    // Directories the command may have run in when a `cd` could not be followed: read, never judged absent from.
    for (const dir of ref.alsoDirs ?? []) {
      const named = relativeDirectory(dir);
      if (named !== undefined) dirs.add(named);
    }
    const bodies: string[] = [];
    const bodyDirs: string[] = [];
    const primary: boolean[] = [];
    let defined = false;
    for (const dir of dirs) {
      const scripts = readScripts(dir);
      if (scripts === undefined) continue;
      for (const key of [ref.name, `pre${ref.name}`, `post${ref.name}`]) {
        if (!Object.hasOwn(scripts, key)) continue;
        const body = scripts[key];
        if (body === undefined) continue;
        bodies.push(body);
        bodyDirs.push(dir);
        primary.push(direct.has(dir));
        if (key === ref.name) defined = true;
      }
    }
    for (const dir of ref.dirs) {
      if (relativeDirectory(dir) === undefined) {
        why ??= 'a directory built at run time, or outside the repository';
        ownLimit = true;
        otherLimit = true;
      } else if (!PLAIN_PATH.test(dir)) {
        why ??= 'a directory name the check does not read as a plain path';
        ownLimit = true;
        otherLimit = true;
      }
    }
    // A walk that stopped at its limit cannot say a script is absent from every package.
    if (walked && walkCut) {
      why ??= WALK_LIMIT;
      ownLimit = true;
      otherLimit = true;
    }
    return {
      defined,
      bodies,
      bodyDirs,
      primary,
      exact: why === undefined,
      onlyUnplaced: ref.unplaced !== undefined && !ownLimit,
      onlySelection: selectionWhy !== undefined && !otherLimit,
      ...(why === undefined ? {} : { why }),
      ...(selectionWhy === undefined ? {} : { selectionWhy })
    };
  };

  return { lookup };
};
