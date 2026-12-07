#!/usr/bin/env bash
# Asserts the structure of the static deploy workflow and its trigger, so CI
# fails when a change widens what the deploy can do: a secret that reaches the
# build job or more than the one deploy step, a build or an install script in
# the job that holds the credential, a cache, a registry runner, a wider token
# scope, a missing environment, or an unpinned third-party action. The
# workflow is held to fixed lists: its top-level keys, the inputs it declares,
# each job's keys, each job's steps in order, the run steps in full, what every
# action step is told, the runner of each job and the deploy concurrency. A
# key, step or input that is not on a list fails, so a change to the workflow
# changes this file in the same commit. Text checks strip comment lines before
# matching; structural checks parse the files with the `yaml` devDependency.
#
# Usage: bash scripts/test-static-deploy-workflow.sh [workflow-file] [trigger-file]
# Requires: bash, grep, node, and the repo's devDependencies installed
# (`pnpm install`), for the `yaml` parser.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEPLOY="${1:-$REPO_ROOT/.github/workflows/apps-static-deploy.yml}"
TRIGGER="${2:-$REPO_ROOT/.github/workflows/apps-static-deploy-trigger.yml}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); echo "PASS: $1"; }
fail() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }
check() { # check DESCRIPTION CONDITION_EXIT_CODE [DETAIL]
  if [ "$2" -eq 0 ]; then pass "$1"; else fail "$1${3:+ ($3)}"; fi
}

for f in "$DEPLOY" "$TRIGGER"; do
  if [ ! -f "$f" ]; then
    fail "file exists ($f)"
    echo "Results: $PASS passed, $FAIL failed"
    exit 1
  fi
done
pass "workflow and trigger exist"

# Comment-only lines removed; text checks work on these copies.
grep -vE '^[[:space:]]*#' "$DEPLOY" >"$WORK/deploy.yml"
grep -vE '^[[:space:]]*#' "$TRIGGER" >"$WORK/trigger.yml"

# Runs a JS expression over the parsed workflow `w` and trigger `t`; prints its
# result as JSON. `expect` compares that with the wanted JSON.
query() {
  DEPLOY_FILE="$DEPLOY" TRIGGER_FILE="$TRIGGER" node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { parse } from "yaml";
    const w = parse(readFileSync(process.env.DEPLOY_FILE, "utf8"));
    const t = parse(readFileSync(process.env.TRIGGER_FILE, "utf8"));
    const jobs = w.jobs ?? {};
    const build = jobs.build ?? {};
    const deploy = jobs.deploy ?? {};
    const steps = (j) => j.steps ?? [];
    const allSteps = Object.values(jobs).flatMap(steps);
    const runs = (j) => steps(j).filter((s) => typeof s.run === "string").map((s) => s.run.trim());
    const hasSecret = (v) => /\bsecrets\b/.test(JSON.stringify(v ?? null));
    const kind = (s) => (typeof s.uses === "string" ? s.uses.replace(/@.*$/, "") : "run");
    const runSteps = (j) => steps(j).filter((s) => typeof s.uses !== "string");
    const withOf = (j, re) => steps(j).filter((s) => re.test(s.uses ?? "")).map((s) => s.with ?? null);
    const guard = (s, mode) => /static-deploy-guard$/.test(s.uses ?? "") && s.with?.check === mode;
    const call = Object.values(t.jobs ?? {}).find((j) => /apps-static-deploy\.yml(@|$)/.test(j.uses ?? "")) ?? {};
    const out = (value) => console.log(JSON.stringify(value));
    '"$1"
}
expect() { # expect DESCRIPTION WANTED_JSON JS_EXPRESSION
  local got
  got="$(query "$3" 2>&1)"
  [ "$got" = "$2" ]
  check "$1" $? "got: $got"
}

# --- Shape ---
expect "workflow starts only by workflow_call" '["workflow_call"]' 'out(Object.keys(w.on ?? {}))'
expect "jobs are exactly build and deploy" '["build","deploy"]' 'out(Object.keys(jobs))'
expect "deploy needs build" '"build"' 'out(deploy.needs)'
expect "workflow top-level keys are exactly name, on, permissions, jobs" '["name","on","permissions","jobs"]' 'out(Object.keys(w))'
expect "each job carries only its expected keys" '[["runs-on","timeout-minutes","permissions","steps"],["needs","runs-on","timeout-minutes","environment","concurrency","permissions","steps"]]' 'out([Object.keys(build), Object.keys(deploy)])'
expect "every job sets timeout-minutes" '["number","number"]' 'out(Object.values(jobs).map((j) => typeof j["timeout-minutes"]))'
# A fresh hosted runner for each job: nothing an earlier run left is there.
expect "each job runs on ubuntu-latest" '["ubuntu-latest","ubuntu-latest"]' 'out([build["runs-on"] ?? null, deploy["runs-on"] ?? null])'

! grep -n 'pull_request' "$WORK/deploy.yml" "$WORK/trigger.yml" >"$WORK/out"
check "no pull request trigger in either file" $? "$(head -3 "$WORK/out" | tr '\n' ';')"

# --- Inputs ---
# What a caller may pass, and what it gets when it passes nothing. The default
# of `production_environment` decides which deploys need a release tag.
expect "the declared inputs are exactly the expected names, each with its required flag, type and default" '{"assets_directory":{"required":false,"type":"string","default":"dist"},"build_env":{"required":false,"type":"string","default":""},"build_script":{"required":false,"type":"string","default":"build"},"environment":{"required":true,"type":"string"},"package_directory":{"required":false,"type":"string","default":""},"production_environment":{"required":false,"type":"string","default":"production"},"working_directory":{"required":false,"type":"string","default":"."},"wrangler_environment":{"required":false,"type":"string","default":""}}' 'out(Object.fromEntries(Object.entries(w.on?.workflow_call?.inputs ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, { required: v?.required, type: v?.type, default: v?.default }])))'

# --- Permissions ---
expect "workflow top-level permissions is {}" '{}' 'out(w.permissions)'
expect "every job grants exactly contents: read" '[{"contents":"read"},{"contents":"read"}]' 'out(Object.values(jobs).map((j) => j.permissions))'

# --- Secrets ---
expect "declared secrets are exactly the two Cloudflare credentials" '["CLOUDFLARE_ACCOUNT_ID","CLOUDFLARE_API_TOKEN"]' 'out(Object.keys(w.on?.workflow_call?.secrets ?? {}).sort())'
# A secret that is not required lets a caller omit it and the deploy start
# with an empty credential.
expect "each declared secret is required" '{"CLOUDFLARE_ACCOUNT_ID":true,"CLOUDFLARE_API_TOKEN":true}' 'out(Object.fromEntries(Object.entries(w.on?.workflow_call?.secrets ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, v?.required])))'
expect "the build job references no secret" 'false' 'out(hasSecret(build))'
expect "exactly one step references secrets, and it is in the deploy job" '[0,1]' 'out([steps(build).filter(hasSecret).length, steps(deploy).filter(hasSecret).length])'
expect "the step holding the secrets is the wrangler deploy step, and they are in its env only" 'true' 'const s = steps(deploy).find(hasSecret) ?? {}; out(/^node_modules\/\.bin\/wrangler deploy /.test((s.run ?? "").trim()) && !hasSecret(s.with) && !hasSecret(s.run) && hasSecret(s.env) && !hasSecret({ ...deploy, steps: undefined }))'

expect "no secrets reference outside the deploy step env and the declaration" 'false' 'const c = structuredClone(w); delete c.on?.workflow_call?.secrets; const last = (c.jobs?.deploy?.steps ?? []).at(-1); if (last) delete last.env; out(hasSecret(c))'

# The last alternative matches the `github` context used whole or by index
# (`github["token"]`, `toJSON(github)`): both can carry the job token.
! grep -nE 'secrets:[[:space:]]*inherit|\bGITHUB_TOKEN\b|github\.token|\btoken:|(^|[^.[:alnum:]_/-])github[[:space:]]*([^.[:alnum:]_/-]|$)' "$WORK/deploy.yml" "$WORK/trigger.yml" >"$WORK/out"
check "no inherited secrets and no job token use" $? "$(head -3 "$WORK/out" | tr '\n' ';')"

# --- Environment ---
expect "only the deploy job declares an environment, taken from the input" '[null,"${{ inputs.environment }}"]' 'out([build.environment ?? null, deploy.environment ?? null])'
expect "a running deploy is never cancelled" 'false' 'out(deploy.concurrency?.["cancel-in-progress"])'
# One group per site and environment: a group that differs per run would let
# two deploys of the same site run at once.
expect "the deploy concurrency is exactly one group per site and environment" '{"group":"static-deploy-${{ github.repository }}-${{ inputs.working_directory }}-${{ inputs.environment }}","cancel-in-progress":false}' 'out(deploy.concurrency ?? null)'

# --- What runs in each job ---
# The Deploy step holds the credential and runs the installed binary itself.
# A package manager there (or in any run step after the install) would load
# the repository's package-manager configuration beside the credential.
expect "the Deploy step runs the installed wrangler binary directly, with no package manager" '"node_modules/.bin/wrangler deploy --env \"$WRANGLER_ENVIRONMENT\""' 'out((steps(deploy).at(-1)?.run ?? "").trim())'
expect "no run step after the deploy job install calls pnpm, npm, npx, corepack or yarn" '[]' 'const d = steps(deploy); const i = d.findIndex((s) => /^pnpm install( |$)/.test((s.run ?? "").trim())); out(i < 0 ? ["no install step"] : d.slice(i + 1).filter((s) => typeof s.run === "string" && /(^|[^A-Za-z0-9_.\/-])(pnpm|pnpx|npm|npx|corepack|yarn)([^A-Za-z0-9_-]|$)/.test(s.run)).map((s) => s.run))'
# The install in the job that holds the credential loads no pnpmfile and runs
# no install script. Its comment-free line is held to both flags.
expect "the deploy job install carries --ignore-scripts and --ignore-pnpmfile" 'true' 'const i = runs(deploy).find((r) => /^pnpm install( |$)/.test(r)) ?? ""; out(/(^| )--ignore-scripts( |$)/.test(i) && /(^| )--ignore-pnpmfile( |$)/.test(i))'
expect "the build job runs the install and the build script" '["pnpm install --frozen-lockfile","pnpm run \"$BUILD_SCRIPT\""]' 'out(runs(build))'
expect "the deploy job runs a scriptless install and the installed wrangler binary, nothing else" '["pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile","node_modules/.bin/wrangler deploy --env \"$WRANGLER_ENVIRONMENT\""]' 'out(runs(deploy))'
expect "each job runs the expected actions and run steps, in order" '[["actions/checkout","pnpm/action-setup","actions/setup-node","run","actions/checkout","./.pipelines/.github/actions/static-deploy-guard","./.pipelines/.github/actions/static-deploy-guard","run","actions/upload-artifact"],["actions/checkout","pnpm/action-setup","actions/setup-node","run","actions/checkout","./.pipelines/.github/actions/static-deploy-guard","./.pipelines/.github/actions/static-deploy-guard","actions/download-artifact","run"]]' 'out([steps(build).map(kind), steps(deploy).map(kind)])'
expect "an action step carries only uses: and with:" '[]' 'out(allSteps.filter((s) => typeof s.uses === "string").flatMap((s) => Object.keys(s).filter((k) => k !== "uses" && k !== "with")))'
expect "the build job run steps are exactly the install and the build, with no other key" '[{"run":"pnpm install --frozen-lockfile"},{"name":"Build","working-directory":"${{ inputs.working_directory }}","env":{"BUILD_SCRIPT":"${{ inputs.build_script }}"},"run":"pnpm run \"$BUILD_SCRIPT\""}]' 'out(runSteps(build))'
expect "the deploy job run steps are exactly the scriptless install and the deploy, with no other key" '[{"run":"pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile"},{"name":"Deploy","working-directory":"${{ inputs.working_directory }}","env":{"WRANGLER_ENVIRONMENT":"${{ inputs.wrangler_environment || inputs.environment }}","CLOUDFLARE_ACCOUNT_ID":"${{ secrets.CLOUDFLARE_ACCOUNT_ID }}","CLOUDFLARE_API_TOKEN":"${{ secrets.CLOUDFLARE_API_TOKEN }}"},"run":"node_modules/.bin/wrangler deploy --env \"$WRANGLER_ENVIRONMENT\""}]' 'out(runSteps(deploy))'
expect "no run: text holds a workflow expression" '[]' 'out(allSteps.filter((s) => typeof s.run === "string" && s.run.includes("${{")).map((s) => s.run))'

! grep -nE '(^|[^[:alnum:]_-])(npx|pnpx|bunx|bun x|npm exec|npm x|pnpm dlx|yarn dlx|(npm|pnpm|yarn|bun) create|npm init)([^[:alnum:]_-]|$)' "$WORK/deploy.yml" "$WORK/trigger.yml" >"$WORK/out"
check "no registry runner" $? "$(head -3 "$WORK/out" | tr '\n' ';')"

# --- Order of the deploy job ---
expect "deploy order: install, context check, config check, artifact, deploy" 'true' 'const d = steps(deploy); const at = (f) => d.findIndex(f); const i = at((s) => /--ignore-scripts/.test(s.run ?? "")); const c = at((s) => guard(s, "context")); const g = at((s) => guard(s, "config")); const a = at((s) => /^actions\/download-artifact@/.test(s.uses ?? "")); const x = at((s) => /wrangler deploy/.test(s.run ?? "")); out(i >= 0 && i < c && c < g && g < a && a < x && x === d.length - 1)'
expect "the build job checks the context before it builds" 'true' 'const b = steps(build); const c = b.findIndex((s) => guard(s, "context")); const r = b.findIndex((s) => /^pnpm run /.test((s.run ?? "").trim())); out(c >= 0 && c < r)'

# --- What the guard is told ---
expect "the build job guard steps get exactly the expected inputs" '[{"check":"context","environment":"${{ inputs.environment }}","production-environment":"${{ inputs.production_environment }}","working-directory":"${{ inputs.working_directory }}","package-directory":"${{ inputs.package_directory }}","assets-directory":"${{ inputs.assets_directory }}","build-script":"${{ inputs.build_script }}"},{"check":"build-env","build-env":"${{ inputs.build_env }}"}]' 'out(withOf(build, /static-deploy-guard$/))'
expect "the deploy job guard steps get exactly the expected inputs" '[{"check":"context","environment":"${{ inputs.environment }}","production-environment":"${{ inputs.production_environment }}","working-directory":"${{ inputs.working_directory }}","package-directory":"${{ inputs.package_directory }}","assets-directory":"${{ inputs.assets_directory }}","build-script":"${{ inputs.build_script }}"},{"check":"config","working-directory":"${{ inputs.working_directory }}","assets-directory":"${{ inputs.assets_directory }}","wrangler-environment":"${{ inputs.wrangler_environment || inputs.environment }}"}]' 'out(withOf(deploy, /static-deploy-guard$/))'

# --- Artifact ---
expect "one artifact, uploaded by build and downloaded by deploy, with the same name and path" 'true' 'const up = steps(build).filter((s) => /^actions\/upload-artifact@/.test(s.uses ?? "")); const down = steps(deploy).filter((s) => /^actions\/download-artifact@/.test(s.uses ?? "")); out(up.length === 1 && down.length === 1 && steps(deploy).every((s) => !/upload-artifact@/.test(s.uses ?? "")) && steps(build).every((s) => !/download-artifact@/.test(s.uses ?? "")) && up[0].with?.name === down[0].with?.name && up[0].with?.path === down[0].with?.path)'
expect "the upload keeps hidden files and fails when empty" '[true,"error"]' 'const up = steps(build).find((s) => /^actions\/upload-artifact@/.test(s.uses ?? "")) ?? {}; out([up.with?.["include-hidden-files"], up.with?.["if-no-files-found"]])'
expect "the upload and the download get exactly the expected inputs" '[[{"name":"static-site","path":"${{ inputs.working_directory }}/${{ inputs.assets_directory }}","include-hidden-files":true,"if-no-files-found":"error","retention-days":7}],[{"name":"static-site","path":"${{ inputs.working_directory }}/${{ inputs.assets_directory }}"}]]' 'out([withOf(build, /^actions\/upload-artifact@/), withOf(deploy, /^actions\/download-artifact@/)])'

# --- Tool setup ---
# With `run_install`, pnpm/action-setup runs its own install, with install
# scripts, before the scriptless one: in the deploy job that is beside the
# credential. It takes no input here.
expect "pnpm/action-setup takes no input in either job" '[[null],[null]]' 'out([withOf(build, /^pnpm\/action-setup@/), withOf(deploy, /^pnpm\/action-setup@/)])'
expect "each setup-node step gets exactly the expected inputs" '[[{"node-version-file":".nvmrc","check-latest":true,"package-manager-cache":false}],[{"node-version-file":".nvmrc","check-latest":true,"package-manager-cache":false}]]' 'out([withOf(build, /^actions\/setup-node@/), withOf(deploy, /^actions\/setup-node@/)])'

# --- Checkouts, caches, pins ---
expect "every checkout sets persist-credentials: false" 'true' 'const c = allSteps.filter((s) => /^actions\/checkout@/.test(s.uses ?? "")); out(c.length > 0 && c.every((s) => s.with?.["persist-credentials"] === false))'

# The first checkout is the caller's commit; the second is this workflow's own
# commit, for the guard action only.
expect "each job checks out the caller commit, then the guard from the workflow commit, and nothing else" '[[{"fetch-depth":1,"persist-credentials":false},{"repository":"${{ job.workflow_repository }}","ref":"${{ job.workflow_sha }}","path":".pipelines","sparse-checkout":".github/actions/static-deploy-guard","persist-credentials":false}],[{"fetch-depth":1,"persist-credentials":false},{"repository":"${{ job.workflow_repository }}","ref":"${{ job.workflow_sha }}","path":".pipelines","sparse-checkout":".github/actions/static-deploy-guard","persist-credentials":false}]]' 'out([withOf(build, /^actions\/checkout@/), withOf(deploy, /^actions\/checkout@/)])'

! grep -nE '^[[:space:]]*(-[[:space:]]*)?cache:|actions/cache|package-manager-cache:[[:space:]]*true' "$WORK/deploy.yml" >"$WORK/out"
check "no cache: input and no actions/cache" $? "$(head -3 "$WORK/out" | tr '\n' ';')"

# Recent setup-node versions restore a package-manager cache on their own
# unless this input is false.
expect "every setup-node step sets package-manager-cache: false" 'true' 'const n = allSteps.filter((s) => /^actions\/setup-node@/.test(s.uses ?? "")); out(n.length > 0 && n.every((s) => s.with?.["package-manager-cache"] === false))'

# A consumer trigger calls the shared workflow itself by ref; that call is
# first-party and is not a third-party action.
! grep -nE '^[[:space:]]*-?[[:space:]]*uses:' "$DEPLOY" "$TRIGGER" \
  | grep -v 'uses: \./' \
  | grep -vE 'uses: 0xPolygon/pipelines/\.github/workflows/apps-static-deploy\.yml@(main|[0-9a-f]{40})([[:space:]]|$)' \
  | grep -vE 'uses: [^[:space:]@]+@[0-9a-f]{40} # v[0-9]+\.[0-9]+\.[0-9]+' >"$WORK/out"
check "every third-party uses: is pinned to a 40-hex SHA with a version comment" $? "$(head -3 "$WORK/out" | tr '\n' ';')"

# --- Trigger ---
expect "trigger top-level permissions is {}" '{}' 'out(t.permissions)'
expect "trigger has one job, and it calls the workflow" '1' 'out(Object.values(t.jobs ?? {}).filter((j) => j === call).length * Object.keys(t.jobs ?? {}).length)'
expect "trigger calling job grants exactly what the workflow's jobs declare" '{"contents":"read"}' 'out(call.permissions)'
expect "trigger passes exactly the declared secrets, by name" '["CLOUDFLARE_ACCOUNT_ID","CLOUDFLARE_API_TOKEN"]' 'out(typeof call.secrets === "object" && call.secrets !== null ? Object.keys(call.secrets).sort() : call.secrets)'
expect "trigger with: keys are declared inputs" '[]' 'const declared = Object.keys(w.on?.workflow_call?.inputs ?? {}); out(Object.keys(call.with ?? {}).filter((k) => !declared.includes(k)))'
expect "trigger starts on push and manual dispatch only" '["push","workflow_dispatch"]' 'out(Object.keys(t.on ?? {}).sort())'
# A tag pattern names one package: no wildcard before `@[0-9]*`.
expect "trigger push names branches, and only release-tag patterns that name a package" 'true' 'const p = t.on?.push ?? {}; out(Array.isArray(p.branches) && p.branches.length > 0 && Array.isArray(p.tags) && p.tags.length > 0 && p.tags.every((x) => typeof x === "string" && /^[^*?+!\[\]]+@\[0-9\]\*$/.test(x)) && Object.keys(p).every((k) => k === "branches" || k === "tags"))'

echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
