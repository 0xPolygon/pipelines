// Checks run by the static deploy workflow, selected by CHECK:
//
//   context    fails unless this run may deploy to ENVIRONMENT. Production is
//              accepted only from the release tag `<name>@<version>` of the
//              package that owns the site; any other environment also from a
//              push or manual run on the default branch.
//   build-env  validates the `NAME=value` build-time lines and appends them to
//              the file named by GITHUB_ENV. Values are never printed.
//   config     fails when the wrangler configuration has a custom build
//              command, which wrangler would run in the deploy step with the
//              credential, when wrangler could read a configuration other
//              than the one checked, when wrangler would load a `.env` file,
//              when the lockfile has a patched package or a package that does
//              not resolve from the registry with an integrity hash, or when
//              the installed wrangler binary is missing; and removes any
//              committed copy of the assets directory so that only the
//              downloaded artifact is deployed.
//
// It reads files and, in `config`, removes one directory. It executes nothing
// from the repository. When a check is in doubt it fails: a deploy that did
// not happen is cheaper than one that should not have.

import { randomUUID } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const BUILD_SCRIPT_PATTERN = /^[A-Za-z0-9:_.-]+$/;
const BUILD_ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const RESERVED_PREFIXES = [
  'GITHUB_',
  'RUNNER_',
  'ACTIONS_',
  'INPUT_',
  'NPM_',
  'PNPM_',
  'NODE_',
  'CLOUDFLARE_',
  'WRANGLER_',
  'LD_',
  'DYLD_'
];
const RESERVED_NAMES = new Set(['PATH', 'HOME', 'SHELL', 'CI', 'BUILD_SCRIPT']);
const WRANGLER_CONFIG_FILES = ['wrangler.toml', 'wrangler.json', 'wrangler.jsonc'];
// `wrangler deploy` follows this file, in the working directory or any
// directory above it, to a different configuration.
const WRANGLER_REDIRECT_FILE = ['.wrangler', 'deploy', 'config.json'];
// wrangler reads these files from the directory it runs in, for every
// command including `deploy`, and merges their values into its process
// environment. Values already in the environment win, so a file cannot replace
// the credential, but it can set any other variable wrangler reads, such as
// the API base URL.
export const wranglerEnvFiles = (environment) => [
  '.env',
  '.env.local',
  `.env.${environment}`,
  `.env.${environment}.local`
];
// The artifact replaces the assets directory, so it must not be a place that
// tools read configuration or code from.
const REFUSED_ASSETS_ROOTS = new Set(['.wrangler', '.git', '.github', '.pipelines']);

// Single-line rendering for values that appear in a log line, so an input can
// never start a new line (and with it a workflow command).
const show = (value) => JSON.stringify(value);

const segmentsOf = (path) => path.split('/').filter((s) => s !== '' && s !== '.');

// Returns why a repository-relative directory input is refused, or null.
export function pathProblem(value) {
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return 'is an absolute path';
  if (value.includes('\\')) return 'contains a backslash';
  if (value.split('/').includes('..')) return "has a '..' segment";
  return null;
}

function checkDirectories({ env, log, names }) {
  for (const name of names) {
    const value = env[name] ?? '';
    const problem = pathProblem(value);
    if (problem) {
      log(`::error::${name} ${show(value)} ${problem}; it must stay inside the repository.`);
      return false;
    }
  }
  const assets = env.ASSETS_DIRECTORY ?? '';
  if (segmentsOf(assets).length === 0) {
    log(
      `::error::ASSETS_DIRECTORY ${show(assets)} is empty or is the working directory itself; ` +
        'it must name the directory the build writes.'
    );
    return false;
  }
  const assetSegments = segmentsOf(assets).map((s) => s.toLowerCase());
  if (assetSegments.includes('node_modules') || REFUSED_ASSETS_ROOTS.has(assetSegments[0])) {
    log(
      `::error::ASSETS_DIRECTORY ${show(assets)} has a node_modules segment or starts with ` +
        `${[...REFUSED_ASSETS_ROOTS].join(', ')}; the deployed artifact would replace files ` +
        'that tools read or run. It must name the directory the build writes.'
    );
    return false;
  }
  return true;
}

// The `<name>@<version>` release tag of the package, or an error message.
function releaseTag({ env, fs, cwd }) {
  const directory = env.PACKAGE_DIRECTORY || env.WORKING_DIRECTORY || '.';
  const file = join(directory, 'package.json');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(resolve(cwd, file), 'utf8'));
  } catch {
    return { error: `cannot read ${show(file)} as JSON` };
  }
  const name = manifest?.name;
  const version = manifest?.version;
  if (typeof name !== 'string' || name === '' || typeof version !== 'string' || version === '') {
    return { error: `${show(file)} has no string "name" and "version"` };
  }
  return { tag: `${name}@${version}` };
}

export function checkContext({ env, log, fs, cwd }) {
  const environment = env.ENVIRONMENT ?? '';
  const production = env.PRODUCTION_ENVIRONMENT ?? '';
  const eventName = env.EVENT_NAME ?? '';
  const ref = env.REF ?? '';
  const defaultBranch = env.DEFAULT_BRANCH ?? '';
  const buildScript = env.BUILD_SCRIPT ?? '';

  for (const [name, value] of [
    ['ENVIRONMENT', environment],
    ['PRODUCTION_ENVIRONMENT', production]
  ]) {
    if (!NAME_PATTERN.test(value)) {
      log(`::error::${name} ${show(value)} is empty or not a valid environment name.`);
      return 1;
    }
  }
  if (defaultBranch === '') {
    log("::error::The repository's default branch is not available in the workflow context.");
    return 1;
  }
  if (eventName !== 'push' && eventName !== 'workflow_dispatch') {
    log(`::error::A static deploy runs only on push or workflow_dispatch; got ${show(eventName)}.`);
    return 1;
  }
  if (!checkDirectories({ env, log, names: ['WORKING_DIRECTORY', 'PACKAGE_DIRECTORY'] })) {
    return 1;
  }
  if (!checkDirectories({ env, log, names: ['ASSETS_DIRECTORY'] })) return 1;
  if (!BUILD_SCRIPT_PATTERN.test(buildScript)) {
    log(`::error::BUILD_SCRIPT ${show(buildScript)} is not a valid package.json script name.`);
    return 1;
  }

  // Environment names are compared without regard to case, so a differently
  // cased name for the production environment is still held to its rule.
  const isProduction = environment.toLowerCase() === production.toLowerCase();
  if (!isProduction && ref === `refs/heads/${defaultBranch}`) {
    log(`Static deploy context ok: ${environment} from ${ref}`);
    return 0;
  }

  const allowed = isProduction
    ? `the release tag <name>@<version> of the package`
    : `refs/heads/${defaultBranch} or the release tag <name>@<version> of the package`;
  if ((env.REF_TYPE ?? '') !== 'tag') {
    log(`::error::${environment} is deployed only from ${allowed}; got ${show(ref)}.`);
    return 1;
  }
  const { tag, error } = releaseTag({ env, fs, cwd });
  if (error) {
    log(`::error::${environment} is deployed only from ${allowed}, and ${error}.`);
    return 1;
  }
  if ((env.REF_NAME ?? '') !== tag) {
    log(
      `::error::${environment} is deployed only from ${allowed} (${show(tag)}); ` +
        `got the tag ${show(env.REF_NAME ?? '')}.`
    );
    return 1;
  }
  log(`Static deploy context ok: ${environment} from the release tag ${tag}`);
  return 0;
}

// Parses BUILD_ENV into [{ name, value }], or returns { error }. The error
// names a line number, never a value.
export function parseBuildEnv(text) {
  const entries = [];
  const seen = new Set();
  const lines = text.split('\n');
  for (const [index, raw] of lines.entries()) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.trim() === '') continue;
    const number = index + 1;
    const eq = line.indexOf('=');
    const name = eq === -1 ? '' : line.slice(0, eq);
    if (!BUILD_ENV_NAME_PATTERN.test(name)) {
      return { error: `line ${number} is not NAME=value with NAME in [A-Z][A-Z0-9_]*` };
    }
    if (RESERVED_NAMES.has(name) || RESERVED_PREFIXES.some((p) => name.startsWith(p))) {
      return { error: `line ${number} sets ${name}, which the build environment may not set` };
    }
    if (seen.has(name)) return { error: `line ${number} sets ${name} a second time` };
    seen.add(name);
    entries.push({ name, value: line.slice(eq + 1) });
  }
  return { entries };
}

export function checkBuildEnv({ env, log, fs, newDelimiter = () => `EOF_${randomUUID()}` }) {
  const { entries, error } = parseBuildEnv(env.BUILD_ENV ?? '');
  if (error) {
    log(`::error::build_env: ${error}.`);
    return 1;
  }
  if (entries.length === 0) {
    log('Build environment ok: no values given');
    return 0;
  }
  const target = env.GITHUB_ENV ?? '';
  if (target === '') {
    log('::error::GITHUB_ENV is not set, so the build environment cannot be exported.');
    return 1;
  }
  let out = '';
  for (const { name, value } of entries) {
    let delimiter = newDelimiter();
    while (value.includes(delimiter)) delimiter = newDelimiter();
    out += `${name}<<${delimiter}\n${value}\n${delimiter}\n`;
  }
  fs.appendFileSync(target, out);
  log(`Build environment ok: exported ${entries.map((e) => e.name).join(', ')}`);
  return 0;
}

// --- wrangler configuration -------------------------------------------------

// A key path that configures a custom build: `build…` at top level, or
// `env.<name>.build…`.
export function isBuildKeyPath(path) {
  return path[0] === 'build' || (path[0] === 'env' && path.length >= 3 && path[2] === 'build');
}

const TOML_ESCAPES = {
  b: '\b',
  t: '\t',
  n: '\n',
  f: '\f',
  r: '\r',
  e: '\x1b',
  '"': '"',
  '\\': '\\'
};

// Returns every key path a TOML document defines: table headers, keys (with
// their table prefix) and keys inside inline tables. It understands enough of
// TOML to find keys reliably (strings of all four kinds, comments, arrays and
// inline tables over several lines) and throws on anything it cannot read.
export function tomlKeyPaths(source) {
  const text = source.startsWith('﻿') ? source.slice(1) : source;
  const paths = [];
  let i = 0;

  const lineAt = () => text.slice(0, i).split('\n').length;
  const fail = (message) => {
    throw new Error(`line ${lineAt()}: ${message}`);
  };
  const skipSpaces = () => {
    while (text[i] === ' ' || text[i] === '\t') i += 1;
  };
  const skipComment = () => {
    if (text[i] !== '#') return;
    while (i < text.length && text[i] !== '\n') i += 1;
  };
  const skipBlank = () => {
    for (;;) {
      skipSpaces();
      if (text[i] === '#') skipComment();
      else if (text[i] === '\n') i += 1;
      else if (text[i] === '\r' && text[i + 1] === '\n') i += 2;
      else return;
    }
  };
  const expectLineEnd = () => {
    skipSpaces();
    skipComment();
    if (i >= text.length) return;
    if (text[i] === '\n') i += 1;
    else if (text[i] === '\r' && text[i + 1] === '\n') i += 2;
    else fail('expected the end of the line');
  };
  const expect = (token) => {
    if (!text.startsWith(token, i)) fail(`expected ${show(token)}`);
    i += token.length;
  };

  const readBasicString = () => {
    i += 1;
    let out = '';
    for (;;) {
      const c = text[i];
      if (c === undefined || c === '\n' || c === '\r') fail('unterminated string');
      i += 1;
      if (c === '"') return out;
      if (c !== '\\') {
        out += c;
        continue;
      }
      const e = text[i];
      i += 1;
      if (e in TOML_ESCAPES) out += TOML_ESCAPES[e];
      else if (e === 'x' || e === 'u' || e === 'U') {
        const width = { x: 2, u: 4, U: 8 }[e];
        const hex = text.slice(i, i + width);
        if (!new RegExp(`^[0-9A-Fa-f]{${width}}$`).test(hex)) fail('bad escape');
        out += String.fromCodePoint(parseInt(hex, 16));
        i += width;
      } else fail('bad escape');
    }
  };
  const readLiteralString = () => {
    const end = text.indexOf("'", i + 1);
    const nl = text.indexOf('\n', i + 1);
    if (end === -1 || (nl !== -1 && nl < end)) fail('unterminated string');
    const out = text.slice(i + 1, end);
    i = end + 1;
    return out;
  };
  // Multi-line strings: only skipped. Up to two quotes may sit right before
  // the closing delimiter as content.
  const skipMultiline = (quote) => {
    const delimiter = quote.repeat(3);
    i += 3;
    for (;;) {
      if (i >= text.length) fail('unterminated multi-line string');
      if (quote === '"' && text[i] === '\\') {
        i += 2;
        continue;
      }
      if (text.startsWith(delimiter, i)) {
        i += 3;
        for (let extra = 0; extra < 2 && text[i] === quote; extra += 1) i += 1;
        return;
      }
      i += 1;
    }
  };

  const readKey = () => {
    const parts = [];
    for (;;) {
      skipSpaces();
      if (text[i] === '"') parts.push(readBasicString());
      else if (text[i] === "'") parts.push(readLiteralString());
      else {
        const m = /^[A-Za-z0-9_-]+/.exec(text.slice(i));
        if (!m) fail('expected a key');
        parts.push(m[0]);
        i += m[0].length;
      }
      skipSpaces();
      if (text[i] !== '.') return parts;
      i += 1;
    }
  };

  const readValue = (path) => {
    skipSpaces();
    const c = text[i];
    if (c === '"' || c === "'") {
      if (text.startsWith(c.repeat(3), i)) skipMultiline(c);
      else if (c === '"') readBasicString();
      else readLiteralString();
    } else if (c === '{') {
      i += 1;
      skipBlank();
      while (text[i] !== '}') {
        const key = path.concat(readKey());
        expect('=');
        paths.push(key);
        readValue(key);
        skipBlank();
        if (text[i] === ',') {
          i += 1;
          skipBlank();
        } else if (text[i] !== '}') fail("expected ',' or '}'");
      }
      i += 1;
    } else if (c === '[') {
      i += 1;
      skipBlank();
      while (text[i] !== ']') {
        readValue(path.concat('[]'));
        skipBlank();
        if (text[i] === ',') {
          i += 1;
          skipBlank();
        } else if (text[i] !== ']') fail("expected ',' or ']'");
      }
      i += 1;
    } else {
      const m = /^[^,\]}#\r\n]*/.exec(text.slice(i));
      const scalar = (m?.[0] ?? '').trimEnd();
      if (!/^[A-Za-z0-9_:.+\- ]+$/.test(scalar)) fail('expected a value');
      i += scalar.length;
    }
  };

  let table = [];
  for (;;) {
    skipBlank();
    if (i >= text.length) return paths;
    if (text[i] === '[') {
      const arrayTable = text[i + 1] === '[';
      i += arrayTable ? 2 : 1;
      table = readKey();
      expect(arrayTable ? ']]' : ']');
      paths.push(table);
    } else {
      const key = table.concat(readKey());
      expect('=');
      paths.push(key);
      readValue(key);
    }
    expectLineEnd();
  }
}

// JSONC to JSON: removes comments and trailing commas outside strings. A line
// comment ends at a carriage return as well as a line feed, as in wrangler's
// own parser.
export function stripJsonc(source) {
  const text = source.startsWith('﻿') ? source.slice(1) : source;
  let noComments = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      noComments += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i += 1;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) throw new Error('unterminated comment');
      noComments += ' ';
      i = end + 2;
    } else {
      noComments += c;
      i += 1;
    }
  }
  let out = '';
  i = 0;
  while (i < noComments.length) {
    const c = noComments[i];
    if (c === '"') {
      let j = i + 1;
      while (j < noComments.length && noComments[j] !== '"') j += noComments[j] === '\\' ? 2 : 1;
      out += noComments.slice(i, j + 1);
      i = j + 1;
    } else if (c === ',' && /^\s*[\]}]/.test(noComments.slice(i + 1))) {
      i += 1;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

// Returns why the wrangler configuration is refused, or null.
export function configProblem({ file, text }) {
  // Parsers disagree on whether a lone carriage return ends a line (and with
  // it a comment), and an editor or diff shows none, so it is refused.
  if (/\r(?!\n)/.test(text)) return 'has a carriage return that is not followed by a line feed';
  if (file.endsWith('.toml')) {
    let paths;
    try {
      paths = tomlKeyPaths(text);
    } catch (err) {
      return `cannot be read (${err.message})`;
    }
    const hit = paths.find(isBuildKeyPath);
    return hit ? `sets ${show(hit.join('.'))}, a custom build command` : null;
  }
  let config;
  try {
    config = JSON.parse(stripJsonc(text));
  } catch {
    return 'does not parse';
  }
  if (!isObject(config)) return 'is not an object';
  if (Object.hasOwn(config, 'build')) return 'sets "build", a custom build command';
  if (isObject(config.env)) {
    for (const [name, value] of Object.entries(config.env)) {
      if (isObject(value) && Object.hasOwn(value, 'build')) {
        return `sets ${show(`env.${name}.build`)}, a custom build command`;
      }
    }
  }
  return null;
}

const LOCKFILE = 'pnpm-lock.yaml';
const WRANGLER_BINARY = ['node_modules', '.bin', 'wrangler'];
const LOCKFILE_VERSION = /^lockfileVersion: '?9\.\d+'?$/;
// A registry resolution: an integrity hash and nothing else. A directory,
// git, tarball or any other resolution carries another key.
const REGISTRY_RESOLUTION = /^\{integrity: [A-Za-z0-9]+-[A-Za-z0-9+/]+={0,2}\}$/;

// Returns why a pnpm lockfile (version 9) is refused, or null: a
// patchedDependencies section, a patched package, or a package whose
// resolution is not a registry resolution with an integrity hash. It reads the
// lines of the file without a YAML parser, because the guard runs with no
// installed dependencies, and refuses whatever it cannot classify.
export function lockfileProblem(text) {
  if (/[\r\t]/.test(text)) return 'has a carriage return or a tab, which a lockfile does not';
  const lines = text.split('\n');
  if (!lines.some((line) => LOCKFILE_VERSION.test(line))) {
    return 'is not a version 9 pnpm lockfile';
  }
  let section = '';
  let entry = null;
  let entries = 0;
  const unresolved = () =>
    entry === null ? null : `has the package ${show(entry)} with no resolution`;
  for (const [index, line] of lines.entries()) {
    if (line === '' || line.startsWith('#')) continue;
    if (!line.startsWith(' ')) {
      const key = /^([A-Za-z][A-Za-z0-9]*):/.exec(line);
      if (!key) return `has a line that cannot be read (line ${index + 1})`;
      if (section === 'packages' && entry !== null) return unresolved();
      section = key[1];
      if (section === 'patchedDependencies') return 'has a patchedDependencies section';
      continue;
    }
    if (line.includes('patch_hash=')) return 'has a patched package';
    if (section !== 'packages') continue;
    const header = /^ {2}(\S.*):$/.exec(line);
    if (header) {
      if (entry !== null) return unresolved();
      entry = header[1].replace(/^'(.*)'$/, '$1');
      entries += 1;
      continue;
    }
    if (/^ {2}\S/.test(line)) return `has a line that cannot be read (line ${index + 1})`;
    const resolution = /^ {4}resolution: (.*)$/.exec(line);
    if (resolution) {
      if (entry === null || !REGISTRY_RESOLUTION.test(resolution[1])) {
        return `has the package ${show(entry ?? '')} that does not resolve from the registry with an integrity hash`;
      }
      entry = null;
    }
  }
  if (entry !== null) return unresolved();
  if (entries === 0) return 'has no packages';
  return null;
}

// The first symbolic link on the way from `root` down through `segments`, or
// null. Stops at the first component that does not exist.
function symlinkOnPath({ fs, root, segments }) {
  let current = root;
  for (const segment of segments) {
    current = join(current, segment);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      return null;
    }
    if (stat.isSymbolicLink()) return current;
  }
  return null;
}

export function checkConfig({ env, log, fs, cwd }) {
  if (!checkDirectories({ env, log, names: ['WORKING_DIRECTORY', 'ASSETS_DIRECTORY'] })) return 1;
  const workingDirectory = env.WORKING_DIRECTORY || '.';
  const assetsDirectory = env.ASSETS_DIRECTORY ?? '';
  const wranglerEnvironment = env.WRANGLER_ENVIRONMENT ?? '';
  if (!NAME_PATTERN.test(wranglerEnvironment)) {
    log(
      `::error::WRANGLER_ENVIRONMENT ${show(wranglerEnvironment)} is empty or not a valid ` +
        'environment name.'
    );
    return 1;
  }

  // wrangler loads `.env` files from the directory it runs in.
  for (const name of wranglerEnvFiles(wranglerEnvironment)) {
    const file = [...segmentsOf(workingDirectory), name].join('/');
    try {
      fs.lstatSync(join(cwd, file));
    } catch {
      continue;
    }
    log(
      `::error::${show(file)} exists; wrangler deploy would load it into its environment ` +
        'alongside the credential. Remove it from the repository.'
    );
    return 1;
  }

  // wrangler looks for its configuration in the working directory and every
  // directory above it, so the file checked below is the one it reads only
  // when no other candidate exists between the working directory and the
  // repository root.
  const workingSegments = segmentsOf(workingDirectory);
  for (let depth = workingSegments.length; depth >= 0; depth -= 1) {
    const directory = workingSegments.slice(0, depth);
    const redirect = [...directory, ...WRANGLER_REDIRECT_FILE];
    if (fs.existsSync(join(cwd, ...redirect))) {
      log(
        `::error::${show(redirect.join('/'))} exists; wrangler deploy would use the ` +
          'configuration it names instead of the one this check reads. Remove it from the repository.'
      );
      return 1;
    }
    if (depth === workingSegments.length) continue;
    for (const name of WRANGLER_CONFIG_FILES) {
      const above = [...directory, name].join('/');
      if (fs.existsSync(join(cwd, above))) {
        log(
          `::error::${show(above)} is above the working directory ${show(workingDirectory)}; ` +
            'wrangler may read it instead of the configuration this check reads. Keep the ' +
            'wrangler configuration in the working directory only.'
        );
        return 1;
      }
    }
  }

  const present = WRANGLER_CONFIG_FILES.filter((f) =>
    fs.existsSync(resolve(cwd, workingDirectory, f))
  );
  if (present.length !== 1) {
    log(
      `::error::${show(workingDirectory)} must hold exactly one of ` +
        `${WRANGLER_CONFIG_FILES.join(', ')}; found ${present.length}.`
    );
    return 1;
  }
  const file = present[0];
  let text;
  try {
    text = fs.readFileSync(resolve(cwd, workingDirectory, file), 'utf8');
  } catch {
    log(`::error::${file} cannot be read.`);
    return 1;
  }
  const problem = configProblem({ file, text });
  if (problem) {
    log(
      `::error::${file} ${problem}. wrangler would run it in the deploy step, which holds ` +
        'the credential; build the site in the build script instead.'
    );
    return 1;
  }

  // The install has already run, from this lockfile. What it holds decides
  // which code the deploy step runs.
  let lockfile;
  try {
    lockfile = fs.readFileSync(join(cwd, LOCKFILE), 'utf8');
  } catch {
    log(`::error::${LOCKFILE} cannot be read.`);
    return 1;
  }
  const lockfileIssue = lockfileProblem(lockfile);
  if (lockfileIssue) {
    log(
      `::error::${LOCKFILE} ${lockfileIssue}. The deploy step runs the installed dependencies, ` +
        'so each must be a registry release with an integrity hash and none may be patched.'
    );
    return 1;
  }

  // The deploy step runs this file directly, without a package manager.
  const binary = [...segmentsOf(workingDirectory), ...WRANGLER_BINARY].join('/');
  try {
    fs.lstatSync(join(cwd, binary));
  } catch {
    log(
      `::error::${show(binary)} does not exist. Add wrangler as a devDependency of the package ` +
        'in the working directory so the install creates it.'
    );
    return 1;
  }

  const segments = [...segmentsOf(workingDirectory), ...segmentsOf(assetsDirectory)];
  const link = symlinkOnPath({ fs, root: cwd, segments });
  if (link) {
    log(
      `::error::${show(segments.join('/'))} passes through a symbolic link; ` +
        'the assets directory must be a plain directory in the checkout.'
    );
    return 1;
  }
  const assetsPath = join(cwd, ...segments);
  if (fs.existsSync(assetsPath)) {
    fs.rmSync(assetsPath, { recursive: true, force: true });
    log(`Removed the committed ${segments.join('/')} from the checkout; the artifact replaces it.`);
  }
  log(`Wrangler configuration ok: ${file} has no custom build command`);
  return 0;
}

export function main({
  env = process.env,
  log = console.log,
  fs = nodeFs,
  cwd = process.cwd(),
  newDelimiter
} = {}) {
  switch (env.CHECK ?? '') {
    case 'context':
      return checkContext({ env, log, fs, cwd });
    case 'build-env':
      return checkBuildEnv({ env, log, fs, newDelimiter });
    case 'config':
      return checkConfig({ env, log, fs, cwd });
    default:
      log(`::error::CHECK ${show(env.CHECK ?? '')} is not one of context, build-env, config.`);
      return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
