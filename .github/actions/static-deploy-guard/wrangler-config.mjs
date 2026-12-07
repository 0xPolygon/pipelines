// Reads a site's wrangler configuration with real parsers, holds it to a short
// allow-list of settings, and writes the validated settings as a fresh JSON
// configuration. The deploy runs that file and never the original, so nothing
// the original names (a file to read, a module rule, a build, a container) can
// reach the step that holds the Cloudflare credential. A setting that is not on
// the list, a duplicate key, a parse error or a value that is not plain data
// fails the check: a site that needs another setting asks for it to be added.
//
// The parsers are direct dependencies of the wrangler package this repository
// pins, so they come from that package's install and from nowhere else.

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PINNED_PACKAGE = join(
  dirname(fileURLToPath(import.meta.url)),
  'wrangler',
  'package.json'
);

// `from` is a package.json whose install holds `smol-toml` and `jsonc-parser`.
export function loadParsers({ from = PINNED_PACKAGE } = {}) {
  const require = createRequire(from);
  return { toml: require('smol-toml'), jsonc: require('jsonc-parser') };
}

// The name a user of wrangler may give an environment: the same pattern the
// guard holds the deployed environment's name to. Letters, digits, - and _, and
// never the name of a member of Object.prototype (toString, valueOf, ...):
// wrangler looks an environment up by name, and a name like that would find an
// inherited function instead of a table.
export const NAME_PATTERN = new RegExp(
  `^(?!(?:${Object.getOwnPropertyNames(Object.prototype).join('|')})$)[A-Za-z0-9][A-Za-z0-9_-]*$`
);

// The name of a variable in `vars`.
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Keys that name a prototype. wrangler reads the file we write with a parser
// that assigns by key, so on its side `__proto__` would change what a lookup
// finds instead of adding a key. They are refused wherever a key is read.
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

class ConfigError extends Error {}

const at = (path, key) => (path === '' ? key : `${path}.${key}`);
const fail = (path, message) => {
  throw new ConfigError(`${path === '' ? 'the configuration' : path} ${message}`);
};
const isTable = (value) =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

// --- Parsing ---------------------------------------------------------------

function nodeValue(node, path) {
  switch (node.type) {
    case 'object': {
      const seen = new Set();
      const entries = [];
      for (const property of node.children ?? []) {
        const [key, value] = property.children ?? [];
        if (key === undefined || value === undefined) fail(path, 'has an incomplete entry');
        if (seen.has(key.value)) fail(at(path, key.value), 'is defined twice');
        seen.add(key.value);
        entries.push([key.value, nodeValue(value, at(path, key.value))]);
      }
      return dictionary(entries);
    }
    case 'array':
      return (node.children ?? []).map((child, i) => nodeValue(child, `${path}[${i}]`));
    case 'string':
    case 'number':
    case 'boolean':
    case 'null':
      return node.value;
    default:
      return fail(path, 'has a value that is not JSON');
  }
}

// Returns the parsed document, or throws a ConfigError. TOML is parsed by
// smol-toml, which refuses a key or table defined twice; JSON with comments
// by jsonc-parser, whose tree is read here so that a duplicate key is refused.
export function parseDocument({ file, text, parsers }) {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (file.endsWith('.toml')) {
    try {
      return parsers.toml.parse(source);
    } catch (err) {
      throw new ConfigError(`cannot be read as TOML (${String(err.message).split('\n')[0]})`);
    }
  }
  const errors = [];
  const tree = parsers.jsonc.parseTree(source, errors, {
    allowTrailingComma: true,
    disallowComments: false,
    allowEmptyContent: false
  });
  if (errors.length > 0 || tree === undefined) {
    const code = errors.length > 0 ? parsers.jsonc.printParseErrorCode(errors[0].error) : 'empty';
    throw new ConfigError(`cannot be read as JSON (${code})`);
  }
  return nodeValue(tree, '');
}

// --- The allow-list ----------------------------------------------------------

// A table with no prototype, so that a key can only ever be an own key.
const dictionary = (entries) => {
  const out = Object.create(null);
  for (const [key, value] of entries) out[key] = value;
  return out;
};
const without = (value, name) =>
  dictionary(
    Object.keys(value)
      .filter((key) => key !== name)
      .map((key) => [key, value[key]])
  );

// Copies a parsed document into tables that have no prototype, refusing a key
// that names a prototype at any depth: top level, environments, `vars` and every
// other table. Everything after this reads own keys only.
function plain(value, path) {
  if (Array.isArray(value)) return value.map((entry, i) => plain(entry, `${path}[${i}]`));
  if (!isTable(value)) return value;
  return dictionary(
    Object.keys(value).map((key) => {
      if (PROTOTYPE_KEYS.has(key)) fail(at(path, key), 'is not a name a configuration may use');
      return [key, plain(value[key], at(path, key))];
    })
  );
}

const string = (value, path) =>
  typeof value === 'string' ? value : fail(path, 'must be a string');
const boolean = (value, path) =>
  typeof value === 'boolean' ? value : fail(path, 'must be true or false');
const number = (value, path) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fail(path, 'must be a number');
const array = (item) => (value, path) =>
  Array.isArray(value)
    ? value.map((entry, i) => item(entry, `${path}[${i}]`))
    : fail(path, 'must be an array');
const either = (first, second) => (value, path) => {
  try {
    return first(value, path);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    return second(value, path);
  }
};

// A table that may hold only the listed settings, each checked by its own
// function. Results come out in the order of the list.
const table = (schema) => (value, path) => {
  if (!isTable(value)) fail(path, 'must be a table');
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(schema, key)) fail(at(path, key), 'is not a setting a static site may use');
  }
  const out = Object.create(null);
  for (const key of Object.keys(schema)) {
    if (Object.hasOwn(value, key)) out[key] = schema[key](value[key], at(path, key));
  }
  return out;
};

// Plain data of any shape: what `vars` holds. Never a path, a binding or code.
const data = (value, path) => {
  if (value === null || ['string', 'boolean'].includes(typeof value)) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map((entry, i) => data(entry, `${path}[${i}]`));
  if (isTable(value)) {
    return dictionary(Object.keys(value).map((key) => [key, data(value[key], at(path, key))]));
  }
  return fail(path, 'must be plain data (text, a number, true or false, a list or a table)');
};

const route = either(
  string,
  table({ pattern: string, custom_domain: boolean, zone_id: string, zone_name: string })
);

const observabilityLogs = table({
  enabled: boolean,
  head_sampling_rate: number,
  persist: boolean,
  invocation_logs: boolean
});

const normalised = (directory) => directory.split('/').filter((s) => s !== '' && s !== '.');

// The settings a table may hold, top level and under each `env.<name>`.
// `main` is read, to know whether a Worker is configured, and never written.
const settings = ({ assetsDirectory }) => ({
  name: string,
  main: string,
  compatibility_date: string,
  compatibility_flags: array(string),
  placement: table({ mode: string, hint: string }),
  workers_dev: boolean,
  preview_urls: boolean,
  send_metrics: boolean,
  assets: table({
    // The assets are downloaded into the assets_directory input, so that is
    // the only directory this may name.
    directory: (value, path) => {
      const wanted = normalised(assetsDirectory).join('/');
      return normalised(string(value, path)).join('/') === wanted
        ? `./${wanted}`
        : fail(
            path,
            `is ${JSON.stringify(value)}, not the assets_directory input ${JSON.stringify(assetsDirectory)}`
          );
    },
    binding: string,
    not_found_handling: string,
    html_handling: string,
    run_worker_first: either(boolean, array(string))
  }),
  routes: array(route),
  route,
  vars: (value, path) => {
    if (!isTable(value)) fail(path, 'must be a table');
    for (const key of Object.keys(value)) {
      if (!VARIABLE_NAME.test(key)) fail(at(path, key), 'is not a valid variable name');
    }
    return data(value, path);
  },
  observability: table({
    enabled: boolean,
    head_sampling_rate: number,
    logs: observabilityLogs
  })
});

// Validates a parsed document. Returns the settings to write (without `main`) and
// whether `main` is configured at the top level or for the deployed environment.
export function validateDocument({ document, assetsDirectory, environment, allowMain = true }) {
  const list = settings({ assetsDirectory });
  const environmentTable = table(list);
  const names = { ...list, env: null };
  const top = table({
    ...list,
    env: (value, path) => {
      if (!isTable(value)) fail(path, 'must be a table');
      return dictionary(
        Object.keys(value).map((name) => {
          // An environment is named by the user, so its name may be neither
          // odd text nor the name of a setting: a table called `vars` would
          // otherwise read as free-form data on one side and as an
          // environment on the other.
          if (!NAME_PATTERN.test(name) || Object.hasOwn(names, name)) {
            fail(at(path, name), 'is not an environment name a static site may use');
          }
          return [name, environmentTable(value[name], at(path, name))];
        })
      );
    }
  })(plain(document, ''), '');
  const scoped =
    top.env !== undefined && Object.hasOwn(top.env, environment) ? top.env[environment] : {};
  const hasMain = Object.hasOwn(top, 'main') || Object.hasOwn(scoped, 'main');
  if (!allowMain && hasMain) fail('main', 'is not written to the deploy configuration');
  const emitted = without(top, 'main');
  if (emitted.env !== undefined) {
    emitted.env = dictionary(
      Object.keys(emitted.env).map((n) => [n, without(emitted.env[n], 'main')])
    );
  }
  return { emitted, hasMain };
}

// Checks one wrangler configuration file's text. Returns { json, hasMain } or
// { error }. `json` is the text of the fresh configuration.
export function checkWranglerConfig({
  file,
  text,
  parsers,
  assetsDirectory,
  environment,
  allowMain
}) {
  try {
    const document = parseDocument({ file, text, parsers });
    const { emitted, hasMain } = validateDocument({
      document,
      assetsDirectory,
      environment,
      allowMain
    });
    return { json: `${JSON.stringify(emitted, null, 2)}\n`, hasMain };
  } catch (err) {
    if (err instanceof ConfigError) return { error: `${file} ${err.message}` };
    throw err;
  }
}
