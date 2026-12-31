import { readdirSync } from 'node:fs';
import { join, posix } from 'node:path';

import type { ScriptRef } from './shell-commands.ts';

import { readRegularFile } from './safe-read.ts';

const MAX_PACKAGE_JSON_BYTES = 1_000_000;
const MAX_WALK_DEPTH = 5;
const MAX_WALK_DIRECTORIES = 400;
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git']);

export interface ScriptLookup {
  /** True when at least one package.json the checker read defines the script. */
  defined: boolean;
  /** Bodies of the script and of its `pre`/`post` hooks, from every package.json that defines it. */
  bodies: string[];
  /**
   * The directory each entry of `bodies` runs in, so a `cd` inside the script starts there. Unset when
   * the reference selects packages or runs workspace-wide, where a body may be any one of many.
   */
  bodyDirs: Array<string | undefined>;
  /**
   * For each entry of `bodies`, whether it was read from a directory the reference names directly (not only
   * from one of its `alsoDirs`, which are read in case a `cd` the check could not follow led there).
   */
  primary: boolean[];
  /**
   * True when every directory the reference names is a plain repository-relative path, the command carries
   * no package selector and does not run workspace-wide, so an absent script really is absent from where
   * the command runs.
   */
  exact: boolean;
  /** True when the only limit is where the command ran (`ref.unplaced`): every directory it names was read. */
  onlyUnplaced: boolean;
  /** The limit of the check's own that made the lookup inexact, in words; set when a directory or the command's place is not known. */
  why?: string;
}

const PLAIN_PATH = /^[A-Za-z0-9_./@+-]+$/;

export interface ScriptReader {
  lookup: (ref: ScriptRef) => ScriptLookup;
}

/** A repository-relative directory, or undefined for one that escapes the repository or holds an expression. */
const relativeDirectory = (dir: string): string | undefined => {
  if (dir.includes('${{') || posix.isAbsolute(dir)) return undefined;
  const normal = posix.normalize(dir === '' ? '.' : dir);
  return normal === '..' || normal.startsWith('../') ? undefined : normal;
};

/**
 * Reads `scripts` from the package.json files of a repository tree, read-only:
 * a file that is a link, too large or not valid JSON counts as absent. A script
 * that no readable file defines is reported as not defined, never as harmless.
 */
export const createScriptReader = (root: string): ScriptReader => {
  const cache = new Map<string, Record<string, string> | undefined>();

  const readScripts = (dir: string): Record<string, string> | undefined => {
    if (cache.has(dir)) return cache.get(dir);
    let scripts: Record<string, string> | undefined;
    try {
      const path = join(root, dir, 'package.json');
      const read = readRegularFile({ path, maxBytes: MAX_PACKAGE_JSON_BYTES });
      if (read.kind === 'text') {
        const doc: unknown = JSON.parse(read.text);
        if (typeof doc === 'object' && doc !== null && 'scripts' in doc) {
          const raw = doc.scripts;
          if (typeof raw === 'object' && raw !== null) {
            scripts = {};
            for (const [name, body] of Object.entries(raw)) {
              if (typeof body === 'string') scripts[name] = body;
            }
          }
        } else if (typeof doc === 'object' && doc !== null) {
          scripts = {};
        }
      }
    } catch {
      scripts = undefined;
    }
    cache.set(dir, scripts);
    return scripts;
  };

  let packageDirs: string[] | undefined;
  const allPackageDirs = (): string[] => {
    if (packageDirs) return packageDirs;
    const found: string[] = [];
    let visited = 0;
    const walk = (dir: string, depth: number): void => {
      if (visited >= MAX_WALK_DIRECTORIES) return;
      visited += 1;
      if (readScripts(dir) !== undefined) found.push(dir);
      if (depth >= MAX_WALK_DEPTH) return;
      let entries;
      try {
        entries = readdirSync(join(root, dir), { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name))
          walk(posix.join(dir, entry.name), depth + 1);
      }
    };
    walk('.', 0);
    packageDirs = found;
    return found;
  };

  const lookup = (ref: ScriptRef): ScriptLookup => {
    // A reference that selects packages or runs workspace-wide is read in the directories the command names
    // and nowhere else, whatever the check follows for a command that selects nothing.
    const selection = ref.wide === true || ref.selects === true;
    const named = (selection && ref.mainDirs !== undefined ? ref.mainDirs : ref.dirs).map(
      relativeDirectory
    );
    const dirs = new Set<string>();
    /** Why an absent script is not known to be absent: the first limit the lookup ran into. */
    let why = ref.unplaced;
    /** Set when the lookup ran into a limit of its own, apart from where the command ran (`ref.unplaced`). */
    let ownLimit = false;
    if (named.length === 0) dirs.add('.');
    for (const dir of named) if (dir !== undefined) dirs.add(dir);
    if (ref.wide) for (const dir of allPackageDirs()) dirs.add(dir);
    const direct = new Set(dirs);
    // Directories the command may have run in when a `cd` could not be followed: read, never judged absent from.
    for (const dir of selection ? [] : (ref.alsoDirs ?? [])) {
      const also = relativeDirectory(dir);
      if (also !== undefined) dirs.add(also);
    }
    const bodies: string[] = [];
    const bodyDirs: Array<string | undefined> = [];
    const primary: boolean[] = [];
    // A selector or a workspace-wide run reads many packages, so which one a body belongs to is not known.
    const placed = ref.wide !== true && ref.selects !== true;
    let defined = false;
    for (const dir of dirs) {
      const scripts = readScripts(dir);
      if (scripts === undefined) continue;
      for (const key of [ref.name, `pre${ref.name}`, `post${ref.name}`]) {
        if (!Object.hasOwn(scripts, key)) continue;
        const body = scripts[key];
        if (body === undefined) continue;
        bodies.push(body);
        bodyDirs.push(placed ? dir : undefined);
        primary.push(direct.has(dir));
        if (key === ref.name) defined = true;
      }
    }
    for (const dir of ref.dirs) {
      if (relativeDirectory(dir) === undefined) {
        why ??= 'a directory built at run time, or outside the repository';
        ownLimit = true;
      } else if (!PLAIN_PATH.test(dir)) {
        why ??= 'a directory name the check does not read as a plain path';
        ownLimit = true;
      }
    }
    // A package selector, or a run across every package, cannot say a script is absent from where it runs.
    if (selection) ownLimit = true;
    return {
      defined,
      bodies,
      bodyDirs,
      primary,
      exact: why === undefined && !selection,
      onlyUnplaced: ref.unplaced !== undefined && !ownLimit,
      ...(why === undefined ? {} : { why })
    };
  };

  return { lookup };
};
