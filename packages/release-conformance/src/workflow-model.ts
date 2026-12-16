import type { Document } from 'yaml';

import { LineCounter, isMap, isNode, isScalar, parseDocument } from 'yaml';

import type {
  EnvSecretRef,
  EnvironmentModel,
  EventModel,
  JobModel,
  PermissionLevel,
  Permissions,
  StepModel,
  UsesRef,
  WorkflowModel
} from './types.ts';

import { INCLUDE_ROOT_SETTING } from './shell-commands.ts';

/** Files larger than this are rejected: workflow files are small, and a huge one is not worth parsing. */
export const MAX_WORKFLOW_BYTES = 1_000_000;
/** Caps alias expansion so a file of nested anchors cannot blow up memory. */
export const MAX_ALIAS_COUNT = 50;

type Path = (string | number)[];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toText = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
};

const toStringList = (value: unknown): string[] | undefined => {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.map(toText);
  return undefined;
};

const toStringMap = (value: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (isRecord(value)) {
    // A list or mapping input (`run_install: [- args: ...]`) is kept as JSON text so it is not read as empty.
    for (const [key, entry] of Object.entries(value))
      out[key] =
        typeof entry === 'object' && entry !== null ? JSON.stringify(entry) : toText(entry);
  }
  return out;
};

const toTypeMap = (value: unknown): Record<string, 'boolean' | 'string' | 'other'> => {
  const out: Record<string, 'boolean' | 'string' | 'other'> = {};
  if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      out[key] =
        typeof entry === 'boolean' ? 'boolean' : typeof entry === 'string' ? 'string' : 'other';
    }
  }
  return out;
};

export const emptyPermissions = (): Permissions => ({ present: false, scopes: {}, line: 0 });

/**
 * GitHub resolves owner and repository names case-insensitively, so identity is
 * compared on the lower-cased pair. The path inside the repository is a file
 * path and keeps its case.
 */
export const parseUses = (raw: string): UsesRef => {
  if (raw.startsWith('./')) {
    return { raw, local: true, owner: '', repo: '', path: raw, ref: '' };
  }
  const match = /^([^/@\s]+)\/([^/@\s]+)(?:\/([^@\s]*))?@(\S+)$/.exec(raw);
  if (match === null) {
    return { raw, local: false, owner: '', repo: '', path: raw, ref: '' };
  }
  return {
    raw,
    local: false,
    owner: (match[1] ?? '').toLowerCase(),
    repo: (match[2] ?? '').toLowerCase(),
    path: match[3] ?? '',
    ref: match[4] ?? ''
  };
};

const toLevel = (value: unknown): PermissionLevel =>
  value === 'write' || value === 'read' ? value : 'none';

const parsePermissions = ({
  value,
  present,
  line
}: {
  value: unknown;
  present: boolean;
  line: number;
}): Permissions => {
  if (!present) return { present: false, scopes: {}, line };
  if (value === 'read-all' || value === 'write-all')
    return { present: true, all: value, scopes: {}, line };
  const scopes: Record<string, PermissionLevel> = {};
  if (isRecord(value)) {
    for (const [scope, level] of Object.entries(value)) scopes[scope] = toLevel(level);
  }
  return { present: true, scopes, line };
};

/**
 * Secret names referenced in an expression. The `secrets` context name and the
 * property syntax are case-insensitive in expressions, and both `secrets.NAME`
 * and `secrets['NAME']` read the same secret.
 */
export const secretReferences = (text: string): string[] => {
  const names: string[] = [];
  for (const match of text.matchAll(
    /\bsecrets\s*(?:\.\s*([A-Za-z0-9_-]+)|\[\s*(?:'([^']*)'|"([^"]*)")\s*\])/gi
  )) {
    names.push(match[1] ?? match[2] ?? match[3] ?? '');
  }
  return names;
};

/**
 * True when an expression uses the `secrets` context in a way that names no single secret:
 * `secrets[matrix.name]`, `toJSON(secrets)`, a bare `secrets`. Such a use can reach any secret, so
 * a caller that must fail closed treats it as holding one.
 */
export const usesSecretsDynamically = (text: string): boolean => {
  for (const expression of text.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
    for (const use of (expression[1] ?? '').matchAll(
      /\bsecrets\b(\s*(?:\.\s*[A-Za-z0-9_-]+|\[\s*(?:'[^']*'|"[^"]*")\s*\]))?/gi
    ))
      if (use[1] === undefined) return true;
  }
  return false;
};

/** Environment variable names the npm client reads its registry token from. */
export const NPM_TOKEN_KEYS = new Set(['NODE_AUTH_TOKEN', 'NPM_TOKEN']);

/**
 * Text that can point the npm client at another registry: an npm config variable, an `.npmrc`, a registry
 * named in any way, or a swapped user or global config file. A plain substring match, so it fails closed:
 * every spelling the check could miss (set-then-export, `$GITHUB_ENV`, a config key) still contains one of these.
 */
export const NPM_REGISTRY_CLASS = /npm_config_|npmrc|registry|userconfig|globalconfig/i;

/** An `env` whose keys or values hold that text. */
const setsRegistry = (env: unknown): boolean =>
  isRecord(env) &&
  Object.entries(env).some(
    ([key, value]) => NPM_REGISTRY_CLASS.test(key) || NPM_REGISTRY_CLASS.test(String(value))
  );

/** An `env` whose keys or values name the setting that adds the workspace root to `-r`. */
const setsRootInclusion = (env: unknown): boolean =>
  isRecord(env) &&
  Object.entries(env).some(
    ([key, value]) => INCLUDE_ROOT_SETTING.test(key) || INCLUDE_ROOT_SETTING.test(String(value))
  );

/** Entries that reference a secret, plus every npm token variable whatever its value. */
const envSecretRefs = (env: unknown): EnvSecretRef[] => {
  const refs: EnvSecretRef[] = [];
  if (isRecord(env)) {
    for (const [key, entry] of Object.entries(env)) {
      const expression = toText(entry);
      if (
        NPM_TOKEN_KEYS.has(key.toUpperCase()) ||
        secretReferences(expression).length > 0 ||
        usesSecretsDynamically(expression)
      )
        refs.push({ key, expression });
    }
  }
  return refs;
};

/** Secret references in `container.env` and each `services.<id>.env`, which every step's container or sidecar reads. */
const containerEnvRefs = (job: Record<string, unknown>): EnvSecretRef[] => {
  const refs: EnvSecretRef[] = [];
  const container = job['container'];
  if (isRecord(container)) refs.push(...envSecretRefs(container['env']));
  const services = job['services'];
  if (isRecord(services))
    for (const service of Object.values(services))
      if (isRecord(service)) refs.push(...envSecretRefs(service['env']));
  return refs;
};

const parseEnvironment = (value: unknown): EnvironmentModel => {
  const name = isRecord(value) ? value['name'] : value;
  const text = toText(name);
  if (text === '') return { kind: 'none' };
  return text.includes('${{') ? { kind: 'expression', text } : { kind: 'literal', name: text };
};

interface Lines {
  doc: Document.Parsed;
  counter: LineCounter;
}

const lineOfKey = ({ doc, counter }: Lines, path: Path): number => {
  const parentPath = path.slice(0, -1);
  const last = path[path.length - 1];
  const parent = parentPath.length === 0 ? doc.contents : doc.getIn(parentPath, true);
  if (isMap(parent)) {
    for (const pair of parent.items) {
      if (isScalar(pair.key) && String(pair.key.value) === String(last) && pair.key.range) {
        return counter.linePos(pair.key.range[0]).line;
      }
    }
  }
  return 0;
};

const lineOfNode = ({ doc, counter }: Lines, path: Path): number => {
  const node = doc.getIn(path, true);
  if (isNode(node) && node.range) return counter.linePos(node.range[0]).line;
  return 0;
};

const eventFromValue = ({
  name,
  value,
  line
}: {
  name: string;
  value: unknown;
  line: number;
}): EventModel => {
  const event: EventModel = { name, line, inputs: [] };
  if (!isRecord(value)) return event;
  const branches = toStringList(value['branches']);
  const branchesIgnore = toStringList(value['branches-ignore']);
  const tags = toStringList(value['tags']);
  const tagsIgnore = toStringList(value['tags-ignore']);
  const paths = toStringList(value['paths']);
  const types = toStringList(value['types']);
  if (branches) event.branches = branches;
  if (branchesIgnore) event.branchesIgnore = branchesIgnore;
  if (tags) event.tags = tags;
  if (tagsIgnore) event.tagsIgnore = tagsIgnore;
  if (paths) event.paths = paths;
  if (types) event.types = types;
  const inputs = value['inputs'];
  if (isRecord(inputs)) event.inputs = Object.keys(inputs);
  return event;
};

/** `on:` may be a string, a list of names, or a map of name to filters. */
const parseEvents = ({ raw, lines }: { raw: unknown; lines: Lines }): EventModel[] => {
  const onLine = lineOfKey(lines, ['on']);
  if (typeof raw === 'string') return [{ name: raw, line: onLine, inputs: [] }];
  if (Array.isArray(raw))
    return raw.map((name) => ({ name: toText(name), line: onLine, inputs: [] }));
  if (isRecord(raw)) {
    return Object.entries(raw).map(([name, value]) =>
      eventFromValue({ name, value, line: lineOfKey(lines, ['on', name]) })
    );
  }
  return [];
};

const literalWorkingDirectory = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' && !value.includes('${{')
    ? value.trim()
    : undefined;

/** A `working-directory` that is set but holds an expression: the directory is known only at run time. */
const expressionWorkingDirectory = (value: unknown): boolean =>
  typeof value === 'string' && value.includes('${{');

const rawDefaultWorkingDirectory = (container: unknown): unknown => {
  if (!isRecord(container)) return undefined;
  const defaults = container['defaults'];
  if (!isRecord(defaults)) return undefined;
  const run = defaults['run'];
  return isRecord(run) ? run['working-directory'] : undefined;
};

/** `defaults.run.working-directory` of a job or of the workflow. */
const defaultWorkingDirectory = (container: unknown): string | undefined =>
  literalWorkingDirectory(rawDefaultWorkingDirectory(container));

const parseSteps = ({
  raw,
  lines,
  jobId
}: {
  raw: unknown;
  lines: Lines;
  jobId: string;
}): StepModel[] => {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry, index): StepModel => {
    const step = isRecord(entry) ? entry : {};
    const uses = typeof step['uses'] === 'string' ? parseUses(step['uses']) : undefined;
    // A step reached through a YAML alias has no node of its own: the alias (or the `steps` key) is the nearest line.
    const model: StepModel = {
      line:
        lineOfNode(lines, ['jobs', jobId, 'steps', index]) ||
        lineOfNode(lines, ['jobs', jobId, 'steps']) ||
        lineOfKey(lines, ['jobs', jobId, 'steps']) ||
        lineOfKey(lines, ['jobs', jobId]),
      with: toStringMap(step['with']),
      envSecretRefs: envSecretRefs(step['env']),
      registryEnv: setsRegistry(step['env']),
      rootEnv: setsRootInclusion(step['env'])
    };
    if (uses) model.uses = uses;
    if (typeof step['run'] === 'string') model.run = step['run'];
    if (typeof step['shell'] === 'string') model.shell = step['shell'];
    const dir = literalWorkingDirectory(step['working-directory']);
    if (dir !== undefined) model.workingDirectory = dir;
    if (expressionWorkingDirectory(step['working-directory'])) model.dynamicWorkingDirectory = true;
    return model;
  });
};

const parseJobs = ({
  raw,
  topLevel,
  topLevelEnv,
  topLevelRegistryEnv,
  topLevelRootEnv,
  topLevelDirectory,
  topLevelDynamic,
  lines
}: {
  raw: unknown;
  topLevel: Permissions;
  topLevelEnv: EnvSecretRef[];
  topLevelRegistryEnv: boolean;
  topLevelRootEnv: boolean;
  topLevelDirectory?: string;
  /** The workflow's `defaults.run.working-directory` holds an expression. */
  topLevelDynamic: boolean;
  lines: Lines;
}): JobModel[] => {
  if (!isRecord(raw)) return [];
  return Object.entries(raw).map(([id, value]): JobModel => {
    const job = isRecord(value) ? value : {};
    const permissions = parsePermissions({
      value: job['permissions'],
      present: 'permissions' in job,
      line: lineOfKey(lines, ['jobs', id, 'permissions'])
    });
    const secrets = job['secrets'];
    const model: JobModel = {
      id,
      line: lineOfKey(lines, ['jobs', id]),
      needs: toStringList(job['needs']) ?? [],
      permissions,
      effectivePermissions: permissions.present ? permissions : topLevel,
      defaultTokenPermissions: !permissions.present && !topLevel.present,
      environment: parseEnvironment(job['environment']),
      secrets: {
        inherit: secrets === 'inherit',
        names: isRecord(secrets) ? Object.keys(secrets) : [],
        values: isRecord(secrets) ? toStringMap(secrets) : {}
      },
      withKeys: isRecord(job['with']) ? Object.keys(job['with']) : [],
      withValues: toStringMap(job['with']),
      withTypes: toTypeMap(job['with']),
      // Workflow-level `env` reaches every job, so its secret references are held by each of them.
      envSecretRefs: [...topLevelEnv, ...envSecretRefs(job['env'])],
      registryEnv: topLevelRegistryEnv || setsRegistry(job['env']),
      rootEnv: topLevelRootEnv || setsRootInclusion(job['env']),
      containerEnvRefs: containerEnvRefs(job),
      steps: parseSteps({ raw: job['steps'], lines, jobId: id })
    };
    if (typeof job['uses'] === 'string') model.uses = parseUses(job['uses']);
    const directory = defaultWorkingDirectory(job) ?? topLevelDirectory;
    if (directory !== undefined) model.workingDirectory = directory;
    // The job's own default wins over the workflow's, so an expression there hides any literal one above it.
    const jobDefault = rawDefaultWorkingDirectory(job);
    if (expressionWorkingDirectory(jobDefault) || (jobDefault === undefined && topLevelDynamic))
      model.dynamicWorkingDirectory = true;
    return model;
  });
};

const failed = ({
  file,
  text,
  reason,
  unreadable = false
}: {
  file: string;
  text: string;
  reason: string;
  unreadable?: boolean;
}): WorkflowModel => ({
  file,
  text,
  parseError: reason,
  ...(unreadable ? { unreadable } : {}),
  events: [],
  permissions: emptyPermissions(),
  jobs: []
});

/** A directory entry that looks like a workflow file but was not read, so it cannot be checked. */
export const unreadableWorkflow = ({ file, reason }: { file: string; reason: string }) =>
  failed({ file, text: '', reason, unreadable: true });

export const parseWorkflow = ({ file, text }: { file: string; text: string }): WorkflowModel => {
  if (Buffer.byteLength(text, 'utf8') > MAX_WORKFLOW_BYTES) {
    return unreadableWorkflow({
      file,
      reason: `file is larger than ${MAX_WORKFLOW_BYTES} bytes`
    });
  }
  const counter = new LineCounter();
  const doc = parseDocument(text, { lineCounter: counter });
  const firstError = doc.errors[0];
  // The parser's own message quotes the offending source line; the code and position are enough.
  if (firstError) {
    const position = firstError.linePos?.[0];
    return failed({
      file,
      text,
      reason: `YAML ${firstError.code}${position ? ` at line ${position.line}` : ''}`
    });
  }

  let raw: unknown;
  try {
    raw = doc.toJS({ maxAliasCount: MAX_ALIAS_COUNT });
  } catch (error) {
    return failed({
      file,
      text,
      reason: error instanceof Error ? error.message : 'could not read the document'
    });
  }
  if (!isRecord(raw)) return failed({ file, text, reason: 'the document is not a mapping' });

  const lines: Lines = { doc, counter };
  const permissions = parsePermissions({
    value: raw['permissions'],
    present: 'permissions' in raw,
    line: lineOfKey(lines, ['permissions'])
  });
  return {
    file,
    text,
    events: parseEvents({ raw: raw['on'], lines }),
    permissions,
    jobs: parseJobs({
      raw: raw['jobs'],
      topLevel: permissions,
      topLevelEnv: envSecretRefs(raw['env']),
      topLevelRegistryEnv: setsRegistry(raw['env']),
      topLevelRootEnv: setsRootInclusion(raw['env']),
      ...(defaultWorkingDirectory(raw) === undefined
        ? {}
        : { topLevelDirectory: defaultWorkingDirectory(raw) }),
      topLevelDynamic: expressionWorkingDirectory(rawDefaultWorkingDirectory(raw)),
      lines
    })
  };
};
