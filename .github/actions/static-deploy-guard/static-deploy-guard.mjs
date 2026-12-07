// Checks run by the static deploy workflow, selected by CHECK:
//
//   context       fails unless this run may deploy to ENVIRONMENT. Production is
//                 accepted only from the release tag `<name>@<version>` of the
//                 package that owns the site; any other environment also from a
//                 push or manual run on the default branch. The tag is compared
//                 with the package.json under REPO_DIRECTORY, read as data. The
//                 working and package directories must be plain paths: the
//                 workflow builds exact sparse-checkout paths from them.
//   build-env     validates the `NAME=value` build-time lines and appends them to
//                 the file named by GITHUB_ENV. Values are never printed.
//   config        build job: fails unless exactly one wrangler configuration
//                 exists and it uses only settings on the allow-list in
//                 wrangler-config.mjs. Exports the file's name and whether it
//                 names a Worker entry (`main`).
//   stage-config  deploy job: reads the wrangler configuration from the sparse
//                 checkout, holds it to the same allow-list and writes the
//                 settings that passed, as a fresh wrangler.json without `main`,
//                 into a new directory, ROOM_DIRECTORY, where the deploy runs.
//                 The original configuration never leaves the checkout.
//   room          deploy job: fails unless ROOM_DIRECTORY holds only that
//                 wrangler.json, the assets directory and, when HAS_MAIN is
//                 true, a directory holding only the Worker bundle; no `.env`
//                 file wrangler would load; and no package.json or tsconfig.json
//                 in it or in any directory above it. Exports the bundle's entry
//                 module.
//
// The configuration parsers are direct dependencies of the pinned wrangler
// package, so the config, stage-config and room checks need that package
// installed.
//
// It reads files and, in `stage-config`, creates one directory. It executes
// nothing from the repository. When a check is in doubt it fails: a deploy that
// did not happen is cheaper than one that should not have.

import { randomUUID } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkWranglerConfig, loadParsers } from './wrangler-config.mjs';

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

// The deploy job's sparse checkout is built by the workflow from the working
// and package directory inputs as exact paths, with no glob. The guard holds
// each input to a plain path, so a name cannot widen what is checked out.
export function plainPathProblem(value) {
  if (value === '.') return null;
  if (/[*?[\]]/.test(value)) return 'contains a glob character (* ? [ ])';
  if (value.split('/').some((s) => s === '' || s === '.' || s === '..')) {
    return "has an empty, '.' or '..' segment";
  }
  return null;
}

// Reads a file as text through one open handle, refusing a link. Throws when
// it cannot, which includes a directory.
function readRegularFile({ fs, path }) {
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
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
    manifest = JSON.parse(
      readRegularFile({ fs, path: resolve(cwd, env.REPO_DIRECTORY || '.', file) })
    );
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
  if (
    !checkDirectories({
      env,
      log,
      names: ['WORKING_DIRECTORY', 'PACKAGE_DIRECTORY', 'REPO_DIRECTORY']
    })
  ) {
    return 1;
  }
  for (const name of ['WORKING_DIRECTORY', 'PACKAGE_DIRECTORY']) {
    const value = env[name] ?? '';
    const problem = name === 'PACKAGE_DIRECTORY' && value === '' ? null : plainPathProblem(value);
    if (problem) {
      log(
        `::error::${name} ${show(value)} ${problem}; the deploy checks out exactly the paths ` +
          'built from it.'
      );
      return 1;
    }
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

// The name the deploy configuration is written under.
export const DEPLOY_CONFIG = 'wrangler.json';

// Reads the one wrangler configuration file in `directory`, or returns { error }.
// Each candidate is opened without following a link and read through that
// handle, so the file that was checked is the file that is read.
function readConfigFile({ fs, directory, label }) {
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
  return found[0];
}

// Reads the one configuration in `directory` and holds it to the allow-list.
// Returns { file, text, json, hasMain } or { error }; `json` is the text of the
// configuration to deploy with.
function loadValidated({ fs, directory, label, parsers, assetsDirectory, environment, allowMain }) {
  const read = readConfigFile({ fs, directory, label });
  if (read.error) return read;
  const text = read.data.toString('utf8');
  const checked = checkWranglerConfig({
    file: read.file,
    text,
    parsers,
    assetsDirectory,
    environment,
    allowMain
  });
  if (checked.error) return { error: checked.error };
  return { file: read.file, text, json: checked.json, hasMain: checked.hasMain };
}

function loadGuardParsers({ log, parsersFrom }) {
  try {
    return loadParsers(parsersFrom === undefined ? {} : { from: parsersFrom });
  } catch (err) {
    log(
      `::error::the configuration parsers cannot be loaded (${err.code ?? err.message}); ` +
        'the pinned wrangler package must be installed.'
    );
    return null;
  }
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

// Build job. The configuration is the one the Worker bundle step reads, and it
// is held to the allow-list so that a site fails here, early, as it would in
// the deploy job.
export function checkConfig({ env, log, fs, cwd, newDelimiter = randomDelimiter, parsersFrom }) {
  if (!checkDirectories({ env, log, names: ['WORKING_DIRECTORY', 'ASSETS_DIRECTORY'] })) return 1;
  const workingDirectory = env.WORKING_DIRECTORY || '.';
  const wranglerEnvironment = checkWranglerEnvironment({ env, log });
  if (wranglerEnvironment === null) return 1;
  const parsers = loadGuardParsers({ log, parsersFrom });
  if (parsers === null) return 1;

  const loaded = loadValidated({
    fs,
    directory: resolve(cwd, workingDirectory),
    label: workingDirectory,
    parsers,
    assetsDirectory: env.ASSETS_DIRECTORY,
    environment: wranglerEnvironment,
    allowMain: true
  });
  if (loaded.error) {
    log(`::error::${loaded.error}`);
    return 1;
  }
  const values = { 'config-file': loaded.file, 'has-main': String(loaded.hasMain) };
  if (!writeOutputs({ env, log, fs, newDelimiter, values })) return 1;
  log(`Wrangler configuration ok: ${loaded.file} uses only settings a static site may use`);
  return 0;
}

const isAbsoluteDirectory = (value) => isAbsolute(value) && !CONTROL_CHARACTER.test(value);

// Deploy job. Reads the site's configuration from the sparse checkout, holds it
// to the allow-list and writes a fresh configuration, with the settings that
// passed and nothing else, into a new directory. That directory holds
// everything the deploy runs from; the original stays where it was checked out.
export function stageConfig({ env, log, fs, cwd, newDelimiter = randomDelimiter, parsersFrom }) {
  if (!checkDirectories({ env, log, names: ['WORKING_DIRECTORY', 'ASSETS_DIRECTORY'] })) return 1;
  if (!checkDirectories({ env, log, names: ['REPO_DIRECTORY'] })) return 1;
  const room = env.ROOM_DIRECTORY ?? '';
  if (!isAbsoluteDirectory(room)) {
    log(`::error::ROOM_DIRECTORY ${show(room)} is not an absolute path.`);
    return 1;
  }
  const wranglerEnvironment = checkWranglerEnvironment({ env, log });
  if (wranglerEnvironment === null) return 1;
  const parsers = loadGuardParsers({ log, parsersFrom });
  if (parsers === null) return 1;
  const workingDirectory = env.WORKING_DIRECTORY || '.';

  const loaded = loadValidated({
    fs,
    directory: resolve(cwd, env.REPO_DIRECTORY || '.', workingDirectory),
    label: workingDirectory,
    parsers,
    assetsDirectory: env.ASSETS_DIRECTORY,
    environment: wranglerEnvironment,
    allowMain: true
  });
  if (loaded.error) {
    log(`::error::${loaded.error}`);
    return 1;
  }
  try {
    fs.mkdirSync(room);
    fs.writeFileSync(join(room, DEPLOY_CONFIG), loaded.json, { flag: 'wx' });
  } catch (err) {
    log(
      `::error::${show(room)} cannot be created with the configuration in it (${err.code ?? err.message}); ` +
        'it must not exist yet.'
    );
    return 1;
  }
  const values = { 'config-file': DEPLOY_CONFIG, 'has-main': String(loaded.hasMain) };
  if (!writeOutputs({ env, log, fs, newDelimiter, values })) return 1;
  log(`Wrote ${DEPLOY_CONFIG} from ${loaded.file} in ${room}`);
  return 0;
}

function roomProblem({ fs, room, assetsDirectory, wranglerEnvironment, hasMain, parsers }) {
  // The only configuration wrangler is given is the one the stage step wrote.
  // It must parse, hold nothing the allow-list refuses (it never holds `main`),
  // and be exactly what writing its own settings again produces.
  const loaded = loadValidated({
    fs,
    directory: room,
    label: room,
    parsers,
    assetsDirectory,
    environment: wranglerEnvironment,
    allowMain: false
  });
  if (loaded.error) return { error: loaded.error };
  const { file } = loaded;
  if (file !== DEPLOY_CONFIG || loaded.text !== loaded.json) {
    return { error: `the deploy directory's configuration is not the one the guard wrote.` };
  }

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
    // The directory holds the bundle and nothing else: wrangler uploads the
    // modules it finds beside the entry, so what sits there is what is deployed.
    const allowed = new Set([modules[0], `${modules[0]}.map`, 'README.md']);
    for (const name of files) {
      if (!allowed.has(name) || !fs.lstatSync(join(bundle, name)).isFile()) {
        return {
          error: `${show(`${BUNDLE_DIRECTORY}/${name}`)} is not part of the bundle, or not a regular file.`
        };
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
export function checkRoom({ env, log, fs, newDelimiter = randomDelimiter, parsersFrom }) {
  if (!checkDirectories({ env, log, names: ['ASSETS_DIRECTORY'] })) return 1;
  const room = env.ROOM_DIRECTORY ?? '';
  if (!isAbsoluteDirectory(room)) {
    log(`::error::ROOM_DIRECTORY ${show(room)} is not an absolute path.`);
    return 1;
  }
  const wranglerEnvironment = checkWranglerEnvironment({ env, log });
  if (wranglerEnvironment === null) return 1;
  if (!['true', 'false'].includes(env.HAS_MAIN ?? '')) {
    log(`::error::HAS_MAIN ${show(env.HAS_MAIN ?? '')} is not true or false.`);
    return 1;
  }
  const parsers = loadGuardParsers({ log, parsersFrom });
  if (parsers === null) return 1;
  let result;
  try {
    result = roomProblem({
      fs,
      room,
      assetsDirectory: env.ASSETS_DIRECTORY,
      wranglerEnvironment,
      hasMain: env.HAS_MAIN === 'true',
      parsers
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
  newDelimiter,
  parsersFrom
} = {}) {
  switch (env.CHECK ?? '') {
    case 'context':
      return checkContext({ env, log, fs, cwd });
    case 'build-env':
      return checkBuildEnv({ env, log, fs, newDelimiter });
    case 'config':
      return checkConfig({ env, log, fs, cwd, newDelimiter, parsersFrom });
    case 'stage-config':
      return stageConfig({ env, log, fs, cwd, newDelimiter, parsersFrom });
    case 'room':
      return checkRoom({ env, log, fs, newDelimiter, parsersFrom });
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
