export type Severity = 'error' | 'notice';

export interface Finding {
  ruleId: string;
  file: string;
  line: number;
  message: string;
  severity: Severity;
}

export type PermissionLevel = 'none' | 'read' | 'write';

/**
 * A `permissions:` block. `present` is false when the key is missing, which
 * means the repository's default token permissions apply. `all` is set for the
 * `read-all` / `write-all` shorthands; otherwise `scopes` holds the listed
 * scopes (an empty map is `permissions: {}`, every scope `none`).
 */
export interface Permissions {
  present: boolean;
  all?: 'read-all' | 'write-all';
  scopes: Record<string, PermissionLevel>;
  line: number;
}

export interface EventModel {
  name: string;
  line: number;
  branches?: string[];
  branchesIgnore?: string[];
  tags?: string[];
  tagsIgnore?: string[];
  paths?: string[];
  types?: string[];
  /** Input names declared under `workflow_dispatch` or `workflow_call`. */
  inputs: string[];
}

export interface UsesRef {
  raw: string;
  local: boolean;
  /** Lower case: GitHub resolves owner and repository names case-insensitively. Empty for local references. */
  owner: string;
  repo: string;
  /** Path inside the repository (`.github/workflows/x.yml`, `./.github/actions/y` for local). */
  path: string;
  ref: string;
}

export type EnvironmentModel =
  | { kind: 'none' }
  | { kind: 'literal'; name: string }
  | { kind: 'expression'; text: string };

export interface EnvSecretRef {
  key: string;
  expression: string;
}

export interface StepModel {
  line: number;
  uses?: UsesRef;
  run?: string;
  with: Record<string, string>;
  envSecretRefs: EnvSecretRef[];
  /** A key or value of the step's `env` names the registry, an `.npmrc` or an npm config variable. */
  registryEnv: boolean;
  /** A key or value of the step's `env` names the setting that adds the workspace root to `-r`. */
  rootEnv: boolean;
  /** Literal `working-directory`, when the step sets one. */
  workingDirectory?: string;
  /** The step's `working-directory` holds an expression, so where it runs is not known. */
  dynamicWorkingDirectory?: boolean;
  /** The step's `shell`, as written; unset means the runner's default (bash). */
  shell?: string;
}

export interface JobModel {
  id: string;
  line: number;
  uses?: UsesRef;
  needs: string[];
  permissions: Permissions;
  /** Job-level block if present, otherwise the top-level block. */
  effectivePermissions: Permissions;
  /** True when neither level declares permissions: the token default applies. */
  defaultTokenPermissions: boolean;
  environment: EnvironmentModel;
  secrets: { inherit: boolean; names: string[]; values: Record<string, string> };
  withKeys: string[];
  withValues: Record<string, string>;
  /** YAML type of each `with` value: a quoted `'true'` is a string, an unquoted `true` a boolean. */
  withTypes: Record<string, 'boolean' | 'string' | 'other'>;
  envSecretRefs: EnvSecretRef[];
  /** A key or value of the job's or the workflow's `env` names the registry, an `.npmrc` or an npm config variable. */
  registryEnv: boolean;
  /** A key or value of the job's or the workflow's `env` names the setting that adds the workspace root to `-r`. */
  rootEnv: boolean;
  /** Secret references in `container.env` and `services.*.env`: code in those containers reads them. */
  containerEnvRefs: EnvSecretRef[];
  /** Literal `defaults.run.working-directory` of the job or the workflow, when set. */
  workingDirectory?: string;
  /** The `defaults.run.working-directory` in effect for the job holds an expression. */
  dynamicWorkingDirectory?: boolean;
  steps: StepModel[];
}

export interface WorkflowModel {
  /** Path relative to the scanned root, forward slashes. */
  file: string;
  text: string;
  /** Set when the file could not be read as a workflow; other fields are then empty. */
  parseError?: string;
  /** True when the file was not read at all (too large, or not a regular file): always an error. */
  unreadable?: boolean;
  events: EventModel[];
  permissions: Permissions;
  jobs: JobModel[];
}

export type FileClass = 'shared-caller' | 'bespoke-publisher' | 'not-in-scope' | 'unparseable';

export interface JobScan {
  jobId: string;
  /** Step `run` text of the job plus the `run` text of local composite actions it uses, comments removed. */
  runText: string;
  holdsPublishCredential: boolean;
  /** `id-token: write` is in effect for the job. */
  holdsIdToken: boolean;
  /** An npm token reaches the job through a secret, an environment value or an `.npmrc` line. */
  holdsNpmToken: boolean;
  runsPublishCommand: boolean;
  /** A publish the job runs is not only a dry run or preview (`--dry-run`). */
  runsLivePublish: boolean;
  /** Only the text-level test saw a publish command, the job holds no npm token, and it holds `id-token: write`. */
  possiblePublish: boolean;
  /** A command in the job nests wrappers deeper than the parser follows, so it was treated as publishing and running code. */
  commandTooDeep: boolean;
  /** The job installs dependencies or runs a build, test or lint step or a repository tool. */
  runsRepositoryCode: boolean;
  /** A command other than a publish, an install run without scripts or an inert command runs in the job. */
  runsOtherCode: boolean;
  /**
   * Ways code in the job can reach its npm token, each with the line it was found on: the token in job
   * or workflow `env`, written to `$GITHUB_ENV` or a shared `.npmrc`, or handed to a step that runs
   * anything but an install without lifecycle scripts. Empty when the token is confined (or absent).
   */
  npmTokenReach: Array<{ line: number; what: string }>;
  /** Local actions the job uses that the checker could not read, with the reason. */
  unreadableActions: Array<{ path: string; reason: string }>;
  /** Commands that globally install npm itself and that the check does not clear (not an exact version, or registry text in the job). */
  blockedNpmUpgrades: string[];
  /** Package scripts the job runs by name that no package.json the checker reads defines. */
  unresolvedScripts: string[];
  /**
   * The part of `unresolvedScripts` the check could not judge, each with the limit that stopped it: where the
   * script runs, or which packages it reaches, is not known exactly, so its absence is not known either.
   */
  unplacedScripts: { name: string; reason: string }[];
}

export interface ScannedFile {
  model: WorkflowModel;
  class: FileClass;
  jobs: JobScan[];
  /** Events that can start this workflow, including those inherited from local callers. */
  entryEvents: EventModel[];
  /** Files that call this one by `uses: ./.github/workflows/<file>`. */
  localCallers: string[];
}

export interface ScanResult {
  root: string;
  files: ScannedFile[];
}

export interface Profile {
  /** Event name to the inputs the canonical declares for it. */
  allowedEvents: Record<string, { inputs: string[] }>;
  secretNames: string[];
  withKeys: string[];
  /** Opt-in `with` keys a caller may pass: the allowed opt-ins the release workflow declares as `workflow_call` inputs. */
  optInWithKeys: string[];
  /** Highest level per scope across the callee's jobs. */
  floor: Record<string, PermissionLevel>;
  ceiling: Record<string, PermissionLevel>;
  allowedRefs: string[];
  /** `<owner>/<repo>/<path>` of the shared release workflow. */
  callee: string;
}

/** What resolving a pinned commit SHA against the shared workflow repository found. */
export type PinVerdict =
  | { kind: 'verified' }
  | { kind: 'not-on-main' }
  | { kind: 'older-than-floor' }
  | { kind: 'not-merge-commit' }
  | { kind: 'unverifiable'; reason: string };

export interface RuleContext {
  /** Verdicts for the full commit SHAs the scanned callers pin to; a SHA missing here is rejected. */
  pins?: ReadonlyMap<string, PinVerdict>;
  defaultBranch: string;
  repository: string;
  /** UTC date, `YYYY-MM-DD`. */
  today: string;
}

export interface RuleParams {
  model: WorkflowModel;
  scan: ScannedFile;
  profile: Profile;
  context: RuleContext;
}

export type Rule = (params: RuleParams) => Finding[];

export interface ActiveException {
  ruleId: string;
  file: string;
  until: string;
  reason: string;
  line: number;
}

export interface CheckResult {
  findings: Finding[];
  exceptions: ActiveException[];
  notInScope: string[];
}
