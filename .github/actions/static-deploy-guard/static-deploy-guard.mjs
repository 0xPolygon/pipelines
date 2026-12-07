// Checks run by the static deploy workflow, selected by CHECK:
//
//   context       fails unless this run may deploy to ENVIRONMENT. Production is
//                 accepted only from the release tag `<name>@<version>` of the
//                 package that owns the site; any other environment also from a
//                 push or manual run on the default branch. Exports the release
//                 tag and the sparse-checkout patterns that name the wrangler
//                 configuration files of WORKING_DIRECTORY.
//   build-env     validates the `NAME=value` build-time lines and appends them to
//                 the file named by GITHUB_ENV. Values are never printed.
//   config        build job: fails when the wrangler configuration has a custom
//                 build command, or when wrangler could read a configuration
//                 other than the one checked. Exports the file's name and
//                 whether it names a Worker entry (`main`).
//   stage-config  deploy job: reads the wrangler configuration from the sparse
//                 checkout, applies the same checks and copies that one file
//                 into a new directory, ROOM_DIRECTORY, where the deploy runs.
//   room          deploy job: fails unless ROOM_DIRECTORY holds only the
//                 configuration, the assets directory and, when a Worker entry
//                 is configured, the Worker bundle; no `.env` file wrangler would
//                 load; and no package.json or tsconfig.json in it or in any
//                 directory above it. Exports the bundle's entry module.
//
// It reads files and, in `stage-config`, creates one directory. It executes
// nothing from the repository. When a check is in doubt it fails: a deploy that
// did not happen is cheaper than one that should not have.

import { randomUUID } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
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
const REFUSED_ASSETS_ROOTS = new Set([
  '.wrangler',
  '.git',
  '.github',
  '.pipelines',
  '.worker-bundle'
]);

// Single-line rendering for values that appear in a log line, so an input can
// never start a new line (and with it a workflow command).
const show = (value) => JSON.stringify(value);

const CONTROL_CHARACTER = /[\x00-\x1f\x7f]/;

const segmentsOf = (path) => path.split('/').filter((s) => s !== '' && s !== '.');

// Returns why a repository-relative directory input is refused, or null.
export function pathProblem(value) {
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return 'is an absolute path';
  if (value.includes('\\')) return 'contains a backslash';
  if (CONTROL_CHARACTER.test(value)) return 'contains a control character';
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
  // The deploy job holds no package.json, so it is given the tag the build job
  // read from it at the same commit.
  const expected = env.EXPECTED_RELEASE_TAG ?? '';
  if (expected !== '') return { tag: expected };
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

// The sparse-checkout patterns that select the wrangler configuration files of
// a directory and nothing else. Glob characters in a name are escaped.
export function sparsePatterns(workingDirectory) {
  const directory = segmentsOf(workingDirectory).map((s) => s.replace(/[\\*?[\]]/g, '\\$&'));
  return WRANGLER_CONFIG_FILES.map((name) => `/${[...directory, name].join('/')}`).join('\n');
}

export function checkContext({ env, log, fs, cwd, newDelimiter = randomDelimiter }) {
  const environment = env.ENVIRONMENT ?? '';
  const production = env.PRODUCTION_ENVIRONMENT ?? '';
  const eventName = env.EVENT_NAME ?? '';
  const ref = env.REF ?? '';
  const defaultBranch = env.DEFAULT_BRANCH ?? '';
  const buildScript = env.BUILD_SCRIPT ?? '';
  const contextOutputs = ({ tag }) =>
    writeOutputs({
      env,
      log,
      fs,
      newDelimiter,
      values: {
        'release-tag': tag,
        'sparse-checkout': sparsePatterns(env.WORKING_DIRECTORY || '.')
      }
    })
      ? 0
      : 1;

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
    return contextOutputs({ tag: '' });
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
  return contextOutputs({ tag });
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

// The name of the directory, inside the deploy directory, that holds the
// Worker bundle the build job made.
export const BUNDLE_DIRECTORY = '.worker-bundle';
const MANIFESTS = ['package.json', 'tsconfig.json'];
const ENTRY_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.m?js$/;

const randomDelimiter = () => `EOF_${randomUUID()}`;

// Appends step outputs in the multi-line form, so a value can never start
// another output. Returns false (after logging) when it cannot.
function writeOutputs({ env, log, fs, newDelimiter, values }) {
  const target = env.GITHUB_OUTPUT ?? '';
  if (target === '') {
    log('::error::GITHUB_OUTPUT is not set, so the check result cannot be exported.');
    return false;
  }
  let out = '';
  for (const [name, value] of Object.entries(values)) {
    let delimiter = newDelimiter();
    while (value.includes(delimiter)) delimiter = newDelimiter();
    out += `${name}<<${delimiter}\n${value}\n${delimiter}\n`;
  }
  fs.appendFileSync(target, out);
  return true;
}

// True when the path exists, including as a dangling link. Any other failure
// to look (a permission error, say) throws, so a check never reads an
// unreadable place as an empty one.
function exists({ fs, path }) {
  try {
    fs.lstatSync(path);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

// Whether the configuration names a Worker entry (`main`) for this environment:
// at the top level, or in the table of the environment that is deployed.
export function namesMain({ file, text, environment }) {
  if (file.endsWith('.toml')) {
    return tomlKeyPaths(text).some(
      (path) =>
        (path.length === 1 && path[0] === 'main') ||
        (path.length === 3 && path[0] === 'env' && path[1] === environment && path[2] === 'main')
    );
  }
  const config = JSON.parse(stripJsonc(text));
  const scoped = isObject(config.env) ? config.env[environment] : undefined;
  return Object.hasOwn(config, 'main') || (isObject(scoped) && Object.hasOwn(scoped, 'main'));
}

// Reads the one wrangler configuration file in `directory` and validates it,
// or returns { error }. Each candidate is opened without following a link and
// read through that handle, so the file that was checked is the file that is
// read.
function loadConfig({ fs, directory, label, environment }) {
  const found = [];
  for (const name of WRANGLER_CONFIG_FILES) {
    let fd;
    try {
      fd = fs.openSync(join(directory, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      return {
        error: `${name} cannot be opened (${err.code}); it must be a regular file, not a link.`
      };
    }
    try {
      if (!fs.fstatSync(fd).isFile()) return { error: `${name} is not a regular file.` };
      found.push({ file: name, data: fs.readFileSync(fd) });
    } finally {
      fs.closeSync(fd);
    }
  }
  if (found.length !== 1) {
    return {
      error:
        `${show(label)} must hold exactly one of ${WRANGLER_CONFIG_FILES.join(', ')}; ` +
        `found ${found.length}.`
    };
  }
  const [{ file, data }] = found;
  const text = data.toString('utf8');
  const problem = configProblem({ file, text });
  if (problem) {
    return {
      error:
        `${file} ${problem}. wrangler would run it in the deploy step, which holds ` +
        'the credential; build the site in the build script instead.'
    };
  }
  let hasMain;
  try {
    hasMain = namesMain({ file, text, environment });
  } catch (err) {
    return { error: `${file} cannot be read (${err.message}).` };
  }
  return { file, data, hasMain };
}

function checkWranglerEnvironment({ env, log }) {
  const wranglerEnvironment = env.WRANGLER_ENVIRONMENT ?? '';
  if (!NAME_PATTERN.test(wranglerEnvironment)) {
    log(
      `::error::WRANGLER_ENVIRONMENT ${show(wranglerEnvironment)} is empty or not a valid ` +
        'environment name.'
    );
    return null;
  }
  return wranglerEnvironment;
}

// Build job. The configuration is the one the Worker bundle step reads, so it
// is held to the same rules as the one the deploy uses.
export function checkConfig({ env, log, fs, cwd, newDelimiter = randomDelimiter }) {
  if (!checkDirectories({ env, log, names: ['WORKING_DIRECTORY', 'ASSETS_DIRECTORY'] })) return 1;
  const workingDirectory = env.WORKING_DIRECTORY || '.';
  const wranglerEnvironment = checkWranglerEnvironment({ env, log });
  if (wranglerEnvironment === null) return 1;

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

  const loaded = loadConfig({
    fs,
    directory: resolve(cwd, workingDirectory),
    label: workingDirectory,
    environment: wranglerEnvironment
  });
  if (loaded.error) {
    log(`::error::${loaded.error}`);
    return 1;
  }
  const values = { 'config-file': loaded.file, 'has-main': String(loaded.hasMain) };
  if (!writeOutputs({ env, log, fs, newDelimiter, values })) return 1;
  log(`Wrangler configuration ok: ${loaded.file} has no custom build command`);
  return 0;
}

const isAbsoluteDirectory = (value) => isAbsolute(value) && !CONTROL_CHARACTER.test(value);

// Deploy job. Copies the one configuration file out of the sparse checkout
// into a new directory, which then holds everything the deploy runs from.
export function stageConfig({ env, log, fs, cwd, newDelimiter = randomDelimiter }) {
  if (!checkDirectories({ env, log, names: ['WORKING_DIRECTORY', 'ASSETS_DIRECTORY'] })) return 1;
  if (!checkDirectories({ env, log, names: ['REPO_DIRECTORY'] })) return 1;
  const room = env.ROOM_DIRECTORY ?? '';
  if (!isAbsoluteDirectory(room)) {
    log(`::error::ROOM_DIRECTORY ${show(room)} is not an absolute path.`);
    return 1;
  }
  const wranglerEnvironment = checkWranglerEnvironment({ env, log });
  if (wranglerEnvironment === null) return 1;
  const workingDirectory = env.WORKING_DIRECTORY || '.';

  const loaded = loadConfig({
    fs,
    directory: resolve(cwd, env.REPO_DIRECTORY || '.', workingDirectory),
    label: workingDirectory,
    environment: wranglerEnvironment
  });
  if (loaded.error) {
    log(`::error::${loaded.error}`);
    return 1;
  }
  try {
    fs.mkdirSync(room);
    fs.writeFileSync(join(room, loaded.file), loaded.data, { flag: 'wx' });
  } catch (err) {
    log(
      `::error::${show(room)} cannot be created with the configuration in it (${err.code ?? err.message}); ` +
        'it must not exist yet.'
    );
    return 1;
  }
  const values = { 'config-file': loaded.file, 'has-main': String(loaded.hasMain) };
  if (!writeOutputs({ env, log, fs, newDelimiter, values })) return 1;
  log(`Staged ${loaded.file} in ${room}`);
  return 0;
}

function roomProblem({ fs, room, assetsDirectory, wranglerEnvironment }) {
  const loaded = loadConfig({ fs, directory: room, label: room, environment: wranglerEnvironment });
  if (loaded.error) return { error: loaded.error };
  const { file, hasMain } = loaded;

  // wrangler loads `.env` files from the directory it runs in.
  for (const name of wranglerEnvFiles(wranglerEnvironment)) {
    if (exists({ fs, path: join(room, name) })) {
      return {
        error:
          `${show(name)} exists in the deploy directory; wrangler deploy would load it into ` +
          'its environment alongside the credential.'
      };
    }
  }

  const assetsTop = segmentsOf(assetsDirectory)[0];
  const expected = new Set([file, assetsTop, ...(hasMain ? [BUNDLE_DIRECTORY] : [])]);
  const names = fs.readdirSync(room);
  const unexpected = names.filter((name) => !expected.has(name));
  const missing = [...expected].filter((name) => !names.includes(name));
  if (unexpected.length > 0 || missing.length > 0) {
    return {
      error:
        'the deploy directory must hold only the wrangler configuration, the assets directory ' +
        (hasMain ? 'and the Worker bundle' : '(no Worker entry is configured, so no bundle)') +
        `; unexpected: [${unexpected.map(show).join(', ')}], missing: [${missing.map(show).join(', ')}].`
    };
  }
  for (const name of [assetsTop, ...(hasMain ? [BUNDLE_DIRECTORY] : [])]) {
    if (!fs.lstatSync(join(room, name)).isDirectory()) {
      return { error: `${show(name)} in the deploy directory is not a plain directory.` };
    }
  }

  let entry = '';
  if (hasMain) {
    const bundle = join(room, BUNDLE_DIRECTORY);
    const files = fs.readdirSync(bundle);
    const modules = files.filter((name) => /\.m?js$/.test(name));
    if (modules.length !== 1 || !ENTRY_FILE.test(modules[0])) {
      return {
        error:
          `${show(BUNDLE_DIRECTORY)} must hold exactly one .js or .mjs module with a plain name; ` +
          `found ${modules.length === 1 ? show(modules[0]) : modules.length}.`
      };
    }
    for (const name of files) {
      if (!fs.lstatSync(join(bundle, name)).isFile()) {
        return { error: `${show(`${BUNDLE_DIRECTORY}/${name}`)} is not a regular file.` };
      }
    }
    entry = `${BUNDLE_DIRECTORY}/${modules[0]}`;
  }

  // Even with a bundle given, wrangler runs esbuild, which reads the nearest
  // package.json and tsconfig.json upward from the directory it runs in and
  // from the entry. Neither may exist in the deploy directory, the bundle
  // directory or any directory above them.
  const chain = new Set(hasMain ? [join(room, BUNDLE_DIRECTORY)] : []);
  for (const start of [room, fs.realpathSync(room)]) {
    for (let dir = start; ; dir = dirname(dir)) {
      chain.add(dir);
      if (dirname(dir) === dir) break;
    }
  }
  for (const dir of chain) {
    for (const name of MANIFESTS) {
      if (exists({ fs, path: join(dir, name) })) {
        return {
          error:
            `${show(join(dir, name))} exists; wrangler reads it when it runs in the deploy ` +
            'directory, so none may exist there or above it.'
        };
      }
    }
  }
  return { file, entry };
}

// Deploy job, after the artifacts are downloaded and before the deploy step.
export function checkRoom({ env, log, fs, newDelimiter = randomDelimiter }) {
  if (!checkDirectories({ env, log, names: ['ASSETS_DIRECTORY'] })) return 1;
  const room = env.ROOM_DIRECTORY ?? '';
  if (!isAbsoluteDirectory(room)) {
    log(`::error::ROOM_DIRECTORY ${show(room)} is not an absolute path.`);
    return 1;
  }
  const wranglerEnvironment = checkWranglerEnvironment({ env, log });
  if (wranglerEnvironment === null) return 1;
  let result;
  try {
    result = roomProblem({
      fs,
      room,
      assetsDirectory: env.ASSETS_DIRECTORY,
      wranglerEnvironment
    });
  } catch (err) {
    log(`::error::the deploy directory cannot be checked (${err.code ?? err.message}).`);
    return 1;
  }
  if (result.error) {
    log(`::error::${result.error}`);
    return 1;
  }
  const values = { 'config-file': result.file, 'bundle-entry': result.entry };
  if (!writeOutputs({ env, log, fs, newDelimiter, values })) return 1;
  log(`Deploy directory ok: ${result.file}${result.entry ? `, Worker ${result.entry}` : ''}`);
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
      return checkContext({ env, log, fs, cwd, newDelimiter });
    case 'build-env':
      return checkBuildEnv({ env, log, fs, newDelimiter });
    case 'config':
      return checkConfig({ env, log, fs, cwd, newDelimiter });
    case 'stage-config':
      return stageConfig({ env, log, fs, cwd, newDelimiter });
    case 'room':
      return checkRoom({ env, log, fs, newDelimiter });
    default:
      log(
        `::error::CHECK ${show(env.CHECK ?? '')} is not one of context, build-env, config, stage-config, room.`
      );
      return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
