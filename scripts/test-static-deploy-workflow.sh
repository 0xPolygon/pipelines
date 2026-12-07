#!/usr/bin/env bash
# Asserts the structure of the static deploy workflow and its trigger, so CI
# fails when a change widens what the deploy can do: a secret that reaches the
# build job or more than the one deploy step, a build or an install script in
# the job that holds the credential, a cache, a registry runner, a wider token
# scope, a missing environment, or an unpinned third-party action. The
# workflow is held to fixed lists: its top-level keys, the inputs it declares,
# each job's keys, the build job's steps in order, the run steps in full, what
# every action step is told, the runner of each job and the deploy concurrency.
# The deploy job, the one that holds the credential, is held exactly: its whole
# step sequence is compared, as one serialized block, with the expected block
# below, so the step count, the order, and each step's uses ref, with, env, run,
# name, if, working-directory and id are all pinned, and an added, removed,
# reordered or edited step fails. A key, step or input that is not on a list
# fails, so a change to the workflow changes this file in the same commit. Text checks strip comment lines before
# matching; structural checks parse the files with the `yaml` devDependency.
#
# Usage: bash scripts/test-static-deploy-workflow.sh [workflow-file] [trigger-file] [repo-root]
# repo-root is the checkout that holds the pinned wrangler package the workflow names.
# Requires: bash, grep, node, and the repo's devDependencies installed
# (`pnpm install`), for the `yaml` parser.
set -uo pipefail

SCRIPT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO_ROOT="${3:-$SCRIPT_ROOT}"
DEPLOY="${1:-$SCRIPT_ROOT/.github/workflows/apps-static-deploy.yml}"
TRIGGER="${2:-$SCRIPT_ROOT/.github/workflows/apps-static-deploy-trigger.yml}"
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
  DEPLOY_FILE="$DEPLOY" TRIGGER_FILE="$TRIGGER" REPO_ROOT="$REPO_ROOT" EXPECTED_DEPLOY_STEPS="$EXPECTED_DEPLOY_STEPS" YAML_FROM="$SCRIPT_ROOT/package.json" node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { createRequire } from "node:module";
    const { parse } = createRequire(process.env.YAML_FROM)("yaml");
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

# --- The deploy job, held exactly ---
# The steps of the deploy job as the workflow writes them, comments aside (a
# `uses:` ref is the full commit SHA, its version comment is a comment). Change
# the workflow and this block in the same commit.
IFS= read -r -d '' EXPECTED_DEPLOY_STEPS <<'EXPECTED' || true
- uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262
  with:
    repository: ${{ job.workflow_repository }}
    ref: ${{ job.workflow_sha }}
    path: .pipelines
    sparse-checkout: .github/actions/static-deploy-guard
    persist-credentials: false
- uses: actions/checkout@34e114876b0b11c390a56381ad16ebd13914f8d5
  with:
    path: repo
    sparse-checkout: |
      ${{ inputs.working_directory == '.' && '/' || format('/{0}/', inputs.working_directory) }}wrangler.toml
      ${{ inputs.working_directory == '.' && '/' || format('/{0}/', inputs.working_directory) }}wrangler.json
      ${{ inputs.working_directory == '.' && '/' || format('/{0}/', inputs.working_directory) }}wrangler.jsonc
      ${{ (inputs.package_directory || inputs.working_directory) == '.' && '/' || format('/{0}/', inputs.package_directory || inputs.working_directory) }}package.json
    sparse-checkout-cone-mode: false
    fetch-depth: 1
    persist-credentials: false
- uses: ./.pipelines/.github/actions/static-deploy-guard
  with:
    check: context
    environment: ${{ inputs.environment }}
    production-environment: ${{ inputs.production_environment }}
    repo-directory: repo
    working-directory: ${{ inputs.working_directory }}
    package-directory: ${{ inputs.package_directory }}
    assets-directory: ${{ inputs.assets_directory }}
    build-script: ${{ inputs.build_script }}
- uses: pnpm/action-setup@41ff72655975bd51cab0327fa583b6e92b6d3061
  with:
    package_json_file: .pipelines/.github/actions/static-deploy-guard/wrangler/package.json
- uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce
  with:
    node-version-file: .pipelines/.github/actions/static-deploy-guard/wrangler/.nvmrc
    check-latest: false
    package-manager-cache: false
- name: Install wrangler
  working-directory: .pipelines/.github/actions/static-deploy-guard/wrangler
  run: pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile
- id: stage
  uses: ./.pipelines/.github/actions/static-deploy-guard
  with:
    check: stage-config
    repo-directory: repo
    room-directory: ${{ runner.temp }}/static-deploy-room
    working-directory: ${{ inputs.working_directory }}
    assets-directory: ${{ inputs.assets_directory }}
    wrangler-environment: ${{ inputs.wrangler_environment || inputs.environment }}
- uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333
  with:
    name: static-site
    path: ${{ runner.temp }}/static-deploy-room/${{ inputs.assets_directory }}
- uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333
  if: steps.stage.outputs.has-main == 'true'
  with:
    name: static-worker
    path: ${{ runner.temp }}/static-deploy-room/.worker-bundle
- id: room
  uses: ./.pipelines/.github/actions/static-deploy-guard
  with:
    check: room
    room-directory: ${{ runner.temp }}/static-deploy-room
    has-main: ${{ steps.stage.outputs.has-main }}
    assets-directory: ${{ inputs.assets_directory }}
    wrangler-environment: ${{ inputs.wrangler_environment || inputs.environment }}
- name: Deploy
  working-directory: ${{ runner.temp }}/static-deploy-room
  env:
    WRANGLER_BIN: ${{ github.workspace }}/.pipelines/.github/actions/static-deploy-guard/wrangler/node_modules/.bin/wrangler
    CONFIG_FILE: ${{ steps.room.outputs.config-file }}
    BUNDLE_ENTRY: ${{ steps.room.outputs.bundle-entry }}
    WRANGLER_ENVIRONMENT: ${{ inputs.wrangler_environment || inputs.environment }}
    CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
    CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
  run: |
    args=(deploy)
    if [ -n "$BUNDLE_ENTRY" ]; then args+=("$BUNDLE_ENTRY" --no-bundle); fi
    exec "$WRANGLER_BIN" "${args[@]}" --config "$CONFIG_FILE" --env "$WRANGLER_ENVIRONMENT"
EXPECTED

# --- Shape ---
expect "the deploy job's steps are exactly the expected block: count, order, and each step's uses, with, env, run, name, if, working-directory and id" 'true' 'const want = parse(process.env.EXPECTED_DEPLOY_STEPS); const canon = (v) => JSON.stringify(v, (k, x) => (x !== null && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)); const got = steps(deploy).map(canon); const exp = Array.isArray(want) ? want.map(canon) : []; const at = exp.length === 0 ? 0 : got.findIndex((s, i) => s !== exp[i]); out(exp.length > 0 && got.length === exp.length && at === -1 ? true : "got " + got.length + " steps, wanted " + exp.length + "; first difference at step " + (at < 0 ? Math.min(got.length, exp.length) : at))'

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
expect "the step holding the secrets is the last step of the deploy job, Deploy, and they are in its env only" 'true' 'const s = steps(deploy).find(hasSecret) ?? {}; out(s.name === "Deploy" && s === steps(deploy).at(-1) && !hasSecret(s.with) && !hasSecret(s.run) && hasSecret(s.env) && !hasSecret({ ...deploy, steps: undefined }))'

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
# The deploy job holds the credential and runs nothing from the site's
# repository: its one install is the wrangler this repository pins, from this
# repository's own lockfile; its checkout of the site's repository is the
# wrangler configuration file alone, copied into a directory under the
# runner's temporary directory, which is where Deploy runs.
expect "the build job runs the repository install, the pinned wrangler install, the build and the Worker bundle, in that order" '["pnpm install --frozen-lockfile","pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile","pnpm run \"$BUILD_SCRIPT\"","\"$WRANGLER_BIN\" deploy --dry-run --outdir \"$RUNNER_TEMP/worker-bundle\" --config \"$CONFIG_FILE\" --env \"$WRANGLER_ENVIRONMENT\""]' 'out(runs(build))'
expect "the deploy job has exactly two run steps: the pinned wrangler install and Deploy" '["Install wrangler","Deploy"]' 'out(runSteps(deploy).map((s) => s.name))'
expect "the only install in the deploy job is in the pinned wrangler directory, without install scripts or pnpmfiles" '[{"name":"Install wrangler","working-directory":".pipelines/.github/actions/static-deploy-guard/wrangler","run":"pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile"}]' 'out(runSteps(deploy).filter((s) => /pnpm|npm|yarn|corepack/.test(s.run ?? "")))'
expect "no run step after the deploy job install calls pnpm, npm, npx, corepack or yarn" '[]' 'const d = steps(deploy); const i = d.findIndex((s) => /^pnpm install( |$)/.test((s.run ?? "").trim())); out(i < 0 ? ["no install step"] : d.slice(i + 1).filter((s) => typeof s.run === "string" && /(^|[^A-Za-z0-9_.\/-])(pnpm|pnpx|npm|npx|corepack|yarn)([^A-Za-z0-9_-]|$)/.test(s.run)).map((s) => s.run))'
expect "no deploy job step works in or installs from the site repository: none has a working directory in the checkout" '[]' 'out(steps(deploy).filter((s) => /inputs\.working_directory|(^|\/)repo(\/|$)|github\.workspace/.test(s["working-directory"] ?? "")).map(kind))'
expect "the deploy job site checkout takes exactly the wrangler configuration paths and the package.json path, built from inputs and fixed names" 'true' 'const c = steps(deploy).filter((s) => /^actions\/checkout@/.test(s.uses ?? "") && !s.with?.repository); const x = c[0]?.with ?? {}; const wd = "${{ inputs.working_directory == \x27.\x27 && \x27/\x27 || format(\x27/{0}/\x27, inputs.working_directory) }}"; const pd = "${{ (inputs.package_directory || inputs.working_directory) == \x27.\x27 && \x27/\x27 || format(\x27/{0}/\x27, inputs.package_directory || inputs.working_directory) }}"; out(c.length === 1 && x.path === "repo" && x["sparse-checkout"] === [wd + "wrangler.toml", wd + "wrangler.json", wd + "wrangler.jsonc", pd + "package.json"].join("\n") + "\n" && x["sparse-checkout-cone-mode"] === false && x["fetch-depth"] === 1 && x["persist-credentials"] === false && Object.keys(x).length === 5)'
# The patterns are exact paths. A glob, or a pattern that comes from a step output
# (which could carry something the repository holds), would let the checkout
# take more than the files the guard reads.
expect "the sparse-checkout patterns hold no glob and read only inputs" 'true' 'const p = (steps(deploy).find((s) => /^actions\/checkout@/.test(s.uses ?? "") && !s.with?.repository)?.with ?? {})["sparse-checkout"] ?? ""; const lit = p.replace(/\$\{\{.*?\}\}/g, ""); const refs = [...p.matchAll(/\$\{\{(.*?)\}\}/g)].map((m) => m[1]); out(p.length > 0 && !/[*?\[\]]/.test(lit) && p.trim().split("\n").every((l) => l.startsWith("${{") || l.startsWith("/")) && refs.length > 0 && refs.every((r) => /\binputs\./.test(r) && !/\b(steps|needs|env|vars|secrets|job|runner|github)\b/.test(r)))'
expect "Deploy runs the wrangler this repository pins, by its absolute path" 'true' 'const s = steps(deploy).at(-1) ?? {}; out(s.name === "Deploy" && s.env?.WRANGLER_BIN === "${{ github.workspace }}/.pipelines/.github/actions/static-deploy-guard/wrangler/node_modules/.bin/wrangler" && /(^|\n)exec "\$WRANGLER_BIN" /.test(s.run ?? "") && !/node_modules\/\.bin/.test(s.run ?? ""))'
expect "Deploy passes the configuration explicitly, from the checked directory" 'true' 'const s = steps(deploy).at(-1) ?? {}; out(/ --config "\$CONFIG_FILE"/.test(s.run ?? "") && s.env?.CONFIG_FILE === "${{ steps.room.outputs.config-file }}")'
expect "Deploy's only configuration is the file the room check reports, and the room check is given nothing from the site checkout" 'true' 'const room = steps(deploy).find((s) => guard(s, "room"))?.with ?? {}; const d = steps(deploy).at(-1) ?? {}; out(d.env?.CONFIG_FILE === "${{ steps.room.outputs.config-file }}" && (d.run ?? "").match(/--config/g)?.length === 1 && !Object.keys(room).some((k) => ["repo-directory", "working-directory", "package-directory"].includes(k)) && !JSON.stringify(d.env).includes("steps.stage") && !JSON.stringify(d.env).includes("steps.config"))'
expect "Deploy runs in the directory under runner.temp that the guard staged, outside the workspace" 'true' 'const s = steps(deploy).at(-1) ?? {}; const wd = s["working-directory"] ?? ""; out(wd === "${{ runner.temp }}/static-deploy-room" && !wd.includes("github.workspace"))'
expect "Deploy passes a bundled entry only with --no-bundle, as the positional script" 'true' 'const s = steps(deploy).at(-1) ?? {}; const r = s.run ?? ""; out(/args=\(deploy\)/.test(r) && /args\+=\("\$BUNDLE_ENTRY" --no-bundle\)/.test(r) && (r.match(/BUNDLE_ENTRY/g) ?? []).length === 2 && s.env?.BUNDLE_ENTRY === "${{ steps.room.outputs.bundle-entry }}")'
# A step that sets PATH or NODE_OPTIONS, or appends to the job's path or
# environment files, could put a file from outside the pinned install on the
# way to the credential.
expect "no deploy job step sets PATH or NODE_OPTIONS or writes the job path or environment files" '[]' 'out(steps(deploy).filter((s) => Object.keys(s.env ?? {}).some((k) => /^(PATH|NODE_OPTIONS|NODE_PATH|LD_PRELOAD)$/i.test(k)) || /GITHUB_PATH|GITHUB_ENV|NODE_OPTIONS|\bPATH=/.test(s.run ?? "")).map(kind))'
# The one place the configuration is written is the guard that stages it. No
# step edits it, and no artifact is downloaded over it.
expect "no run step names the wrangler configuration other than as --config" '[]' 'out(allSteps.filter((s) => typeof s.run === "string" && /CONFIG_FILE|wrangler\.(toml|jsonc?)/.test(s.run.replaceAll("--config \"$CONFIG_FILE\"", ""))).map((s) => s.run))'
expect "every artifact download in the deploy job lands inside the deploy directory" '[]' 'out(steps(deploy).filter((s) => /^actions\/download-artifact@/.test(s.uses ?? "") && !(s.with?.path ?? "").startsWith("${{ runner.temp }}/static-deploy-room/")).map((s) => s.with?.path))'
expect "the build job runs the install, the pinned wrangler install, the build and the Worker bundle with no key beyond the expected ones" '[{"run":"pnpm install --frozen-lockfile"},{"name":"Install wrangler","working-directory":".pipelines/.github/actions/static-deploy-guard/wrangler","run":"pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile"},{"name":"Build","working-directory":"${{ inputs.working_directory }}","env":{"BUILD_SCRIPT":"${{ inputs.build_script }}"},"run":"pnpm run \"$BUILD_SCRIPT\""},{"name":"Bundle Worker","if":"steps.config.outputs.has-main == QtrueQ","working-directory":"${{ inputs.working_directory }}","env":{"WRANGLER_BIN":"${{ github.workspace }}/.pipelines/.github/actions/static-deploy-guard/wrangler/node_modules/.bin/wrangler","CONFIG_FILE":"${{ steps.config.outputs.config-file }}","WRANGLER_ENVIRONMENT":"${{ inputs.wrangler_environment || inputs.environment }}","WRANGLER_SEND_METRICS":"false"},"run":"\"$WRANGLER_BIN\" deploy --dry-run --outdir \"$RUNNER_TEMP/worker-bundle\" --config \"$CONFIG_FILE\" --env \"$WRANGLER_ENVIRONMENT\""}]' 'out(runSteps(build).map((s) => (s.if ? { ...s, if: s.if.replaceAll("\x27", "Q") } : s)))'
expect "the deploy job Install wrangler and Deploy steps carry only the expected keys" '[["name","working-directory","run"],["name","working-directory","env","run"]]' 'out(runSteps(deploy).map((s) => Object.keys(s)))'
expect "the Deploy env is exactly the pinned binary, the configuration, the bundle entry, the environment and the two credentials" '["WRANGLER_BIN","CONFIG_FILE","BUNDLE_ENTRY","WRANGLER_ENVIRONMENT","CLOUDFLARE_ACCOUNT_ID","CLOUDFLARE_API_TOKEN"]' 'out(Object.keys((steps(deploy).at(-1) ?? {}).env ?? {}))'
expect "an action step carries only uses:, with:, id: and if:" '[]' 'out(allSteps.filter((s) => typeof s.uses === "string").flatMap((s) => Object.keys(s).filter((k) => !["uses", "with", "id", "if"].includes(k))))'
expect "the only conditions are on the Worker steps, and they test only whether the configuration names a Worker entry" '[true,true,true]' 'const cond = allSteps.filter((s) => s.if !== undefined); out(cond.map((s) => s.if === "steps.config.outputs.has-main == \x27true\x27" || s.if === "steps.stage.outputs.has-main == \x27true\x27"))'
expect "no run: text holds a workflow expression" '[]' 'out(allSteps.filter((s) => typeof s.run === "string" && s.run.includes("${{")).map((s) => s.run))'

! grep -nE '(^|[^[:alnum:]_-])(npx|pnpx|bunx|bun x|npm exec|npm x|pnpm dlx|yarn dlx|(npm|pnpm|yarn|bun) create|npm init)([^[:alnum:]_-]|$)' "$WORK/deploy.yml" "$WORK/trigger.yml" >"$WORK/out"
check "no registry runner" $? "$(head -3 "$WORK/out" | tr '\n' ';')"

# --- Order of the jobs ---
expect "each job runs the expected actions and run steps, in order" '[["actions/checkout","pnpm/action-setup","actions/setup-node","run","actions/checkout","./.pipelines/.github/actions/static-deploy-guard","./.pipelines/.github/actions/static-deploy-guard","run","./.pipelines/.github/actions/static-deploy-guard","run","run","actions/upload-artifact","actions/upload-artifact"],["actions/checkout","actions/checkout","./.pipelines/.github/actions/static-deploy-guard","pnpm/action-setup","actions/setup-node","run","./.pipelines/.github/actions/static-deploy-guard","actions/download-artifact","actions/download-artifact","./.pipelines/.github/actions/static-deploy-guard","run"]]' 'out([steps(build).map(kind), steps(deploy).map(kind)])'
expect "the build job checks the context, installs the pinned wrangler (the guard reads its parsers) and checks the configuration before it builds, and builds before it bundles" 'true' 'const b = steps(build); const c = b.findIndex((s) => guard(s, "context")); const p = b.findIndex((s) => /^pnpm install --frozen-lockfile --ignore-scripts/.test(s.run ?? "")); const g = b.findIndex((s) => guard(s, "config")); const r = b.findIndex((s) => /^pnpm run /.test((s.run ?? "").trim())); const m = b.findIndex((s) => /deploy --dry-run/.test(s.run ?? "")); out(c >= 0 && c < p && p < g && g < r && r < m)'
expect "deploy order: pipelines checkout, site checkout, context check, wrangler install, staging, artifacts, directory check, deploy" 'true' 'const d = steps(deploy); const at = (f) => d.findIndex(f); const p = at((s) => /^actions\/checkout@/.test(s.uses ?? "") && s.with?.path === ".pipelines"); const o = at((s) => /^actions\/checkout@/.test(s.uses ?? "") && s.with?.path === "repo"); const c = at((s) => guard(s, "context")); const i = at((s) => /^pnpm install/.test(s.run ?? "")); const g = at((s) => guard(s, "stage-config")); const a = at((s) => /^actions\/download-artifact@/.test(s.uses ?? "")); const m = at((s) => guard(s, "room")); const x = at((s) => s.name === "Deploy"); out(p === 0 && p < o && o < c && c < i && i < g && g < a && a < m && m < x && x === d.length - 1)'

# --- What the guard is told ---
expect "the build job guard steps get exactly the expected inputs" '[{"check":"context","environment":"${{ inputs.environment }}","production-environment":"${{ inputs.production_environment }}","working-directory":"${{ inputs.working_directory }}","package-directory":"${{ inputs.package_directory }}","assets-directory":"${{ inputs.assets_directory }}","build-script":"${{ inputs.build_script }}"},{"check":"build-env","build-env":"${{ inputs.build_env }}"},{"check":"config","working-directory":"${{ inputs.working_directory }}","assets-directory":"${{ inputs.assets_directory }}","wrangler-environment":"${{ inputs.wrangler_environment || inputs.environment }}"}]' 'out(withOf(build, /static-deploy-guard$/))'
expect "the deploy job guard steps get exactly the expected inputs" '[{"check":"context","environment":"${{ inputs.environment }}","production-environment":"${{ inputs.production_environment }}","repo-directory":"repo","working-directory":"${{ inputs.working_directory }}","package-directory":"${{ inputs.package_directory }}","assets-directory":"${{ inputs.assets_directory }}","build-script":"${{ inputs.build_script }}"},{"check":"stage-config","repo-directory":"repo","room-directory":"${{ runner.temp }}/static-deploy-room","working-directory":"${{ inputs.working_directory }}","assets-directory":"${{ inputs.assets_directory }}","wrangler-environment":"${{ inputs.wrangler_environment || inputs.environment }}"},{"check":"room","room-directory":"${{ runner.temp }}/static-deploy-room","has-main":"${{ steps.stage.outputs.has-main }}","assets-directory":"${{ inputs.assets_directory }}","wrangler-environment":"${{ inputs.wrangler_environment || inputs.environment }}"}]' 'out(withOf(deploy, /static-deploy-guard$/))'
expect "the guard steps whose outputs a later step reads carry the ids it reads" '[["config"],["stage","room"]]' 'out([steps(build), steps(deploy)].map((j) => j.filter((s) => /static-deploy-guard$/.test(s.uses ?? "") && s.id).map((s) => s.id)))'

# --- Artifacts ---
# The site and the bundled Worker travel as two artifacts, the second outside
# the assets directory, so the Worker is never published as a static asset.
expect "the site artifact has the same name in the upload and the download, and each path is the assets directory in its job" 'true' 'const up = steps(build).filter((s) => /^actions\/upload-artifact@/.test(s.uses ?? "") && s.with?.name === "static-site"); const down = steps(deploy).filter((s) => /^actions\/download-artifact@/.test(s.uses ?? "") && s.with?.name === "static-site"); out(up.length === 1 && down.length === 1 && up[0].with?.path === "${{ inputs.working_directory }}/${{ inputs.assets_directory }}" && down[0].with?.path === "${{ runner.temp }}/static-deploy-room/${{ inputs.assets_directory }}")'
expect "the Worker artifact has the same name in the upload and the download, and both steps run only when a Worker is configured" 'true' 'const up = steps(build).filter((s) => /^actions\/upload-artifact@/.test(s.uses ?? "") && s.with?.name === "static-worker"); const down = steps(deploy).filter((s) => /^actions\/download-artifact@/.test(s.uses ?? "") && s.with?.name === "static-worker"); out(up.length === 1 && down.length === 1 && up[0].if === "steps.config.outputs.has-main == \x27true\x27" && down[0].if === "steps.stage.outputs.has-main == \x27true\x27")'
expect "there are exactly two artifacts, uploaded by build and downloaded by deploy" 'true' 'const u = steps(build).filter((s) => /upload-artifact@/.test(s.uses ?? "")).length; const d = steps(deploy).filter((s) => /download-artifact@/.test(s.uses ?? "")).length; out(u === 2 && d === 2 && steps(deploy).every((s) => !/upload-artifact@/.test(s.uses ?? "")) && steps(build).every((s) => !/download-artifact@/.test(s.uses ?? "")))'
expect "the Worker bundle path is outside the assets directory and the working directory, in both jobs" 'true' 'const up = steps(build).find((s) => s.with?.name === "static-worker" && /upload-artifact@/.test(s.uses ?? "")) ?? {}; const down = steps(deploy).find((s) => s.with?.name === "static-worker" && /download-artifact@/.test(s.uses ?? "")) ?? {}; const u = up.with?.path ?? ""; const d = down.with?.path ?? ""; out(u === "${{ runner.temp }}/worker-bundle" && d === "${{ runner.temp }}/static-deploy-room/.worker-bundle" && !/inputs\.(assets_directory|working_directory)/.test(u + d))'
expect "the upload keeps hidden files and fails when empty" '[true,"error"]' 'const up = steps(build).find((s) => /^actions\/upload-artifact@/.test(s.uses ?? "") && s.with?.name === "static-site") ?? {}; out([up.with?.["include-hidden-files"], up.with?.["if-no-files-found"]])'
expect "the uploads and the downloads get exactly the expected inputs" '[[{"name":"static-site","path":"${{ inputs.working_directory }}/${{ inputs.assets_directory }}","include-hidden-files":true,"if-no-files-found":"error","retention-days":7},{"name":"static-worker","path":"${{ runner.temp }}/worker-bundle","if-no-files-found":"error","retention-days":7}],[{"name":"static-site","path":"${{ runner.temp }}/static-deploy-room/${{ inputs.assets_directory }}"},{"name":"static-worker","path":"${{ runner.temp }}/static-deploy-room/.worker-bundle"}]]' 'out([withOf(build, /^actions\/upload-artifact@/), withOf(deploy, /^actions\/download-artifact@/)])'

# --- Tool setup ---
# With run_install, pnpm/action-setup runs its own install, with install
# scripts, before the scriptless one. It takes no input in the build job, which
# uses the site's pnpm; in the deploy job it reads the pnpm version from the
# package this repository owns.
expect "pnpm/action-setup takes no input in the build job and reads this repository's package in the deploy job" '[[null],[{"package_json_file":".pipelines/.github/actions/static-deploy-guard/wrangler/package.json"}]]' 'out([withOf(build, /^pnpm\/action-setup@/), withOf(deploy, /^pnpm\/action-setup@/)])'
expect "each setup-node step gets exactly the expected inputs" '[[{"node-version-file":".nvmrc","check-latest":true,"package-manager-cache":false}],[{"node-version-file":".pipelines/.github/actions/static-deploy-guard/wrangler/.nvmrc","check-latest":false,"package-manager-cache":false}]]' 'out([withOf(build, /^actions\/setup-node@/), withOf(deploy, /^actions\/setup-node@/)])'
expect "the pnpm that installs the pinned wrangler in the deploy job is pinned by this repository: action-setup reads this repository's package, which names one exact version" 'true' 'const s = steps(deploy).filter((s) => /^pnpm\/action-setup@/.test(s.uses ?? "")); const a = s[0]?.with ?? {}; const f = a.package_json_file ?? ""; const base = ".pipelines/.github/actions/static-deploy-guard/wrangler/"; const pkg = f === base + "package.json" ? JSON.parse(readFileSync(process.env.REPO_ROOT + "/" + f.slice(".pipelines/".length), "utf8")) : {}; out(s.length === 1 && Object.keys(a).join() === "package_json_file" && /^pnpm@\d+\.\d+\.\d+$/.test(pkg.packageManager ?? ""))'
expect "the Node version of the deploy job is pinned by this repository to an exact version, never read from the site repository and never moved to a newer one" 'true' 'const s = steps(deploy).filter((s) => /^actions\/setup-node@/.test(s.uses ?? "")); const a = s[0]?.with ?? {}; const f = a["node-version-file"] ?? ""; const base = ".pipelines/.github/actions/static-deploy-guard/wrangler/"; const v = f === base + ".nvmrc" ? readFileSync(process.env.REPO_ROOT + "/" + f.slice(".pipelines/".length), "utf8").trim() : ""; out(s.length === 1 && a["node-version"] === undefined && a["check-latest"] === false && /^\d+\.\d+\.\d+$/.test(v))'
expect "no deploy job step input points into the site checkout, apart from the checkout path and the guard repo-directory" '[]' 'out(steps(deploy).flatMap((s) => Object.entries(s.with ?? {}).filter(([k, v]) => !(k === "path" && /^actions\/checkout@/.test(s.uses ?? "")) && k !== "repo-directory" && /(^|[ \/])repo(\/|$)/.test(String(v))).map(([k]) => k)))'

# --- Checkouts, caches, pins ---
expect "every checkout sets persist-credentials: false" 'true' 'const c = allSteps.filter((s) => /^actions\/checkout@/.test(s.uses ?? "")); out(c.length > 0 && c.every((s) => s.with?.["persist-credentials"] === false))'

# The deploy job checks out this workflow's own commit before the site's; the
# build job does the reverse, so its install never sees the first.
expect "each checkout of this workflow's own commit is the guard and the pinned wrangler only" 'true' 'const c = allSteps.filter((s) => s.with?.repository === "${{ job.workflow_repository }}"); out(c.length === 2 && c.every((s) => s.with?.ref === "${{ job.workflow_sha }}" && s.with?.path === ".pipelines" && s.with?.["sparse-checkout"] === ".github/actions/static-deploy-guard" && s.with?.["persist-credentials"] === false))'
expect "the build job checks out the whole site repository" '[{"fetch-depth":1,"persist-credentials":false}]' 'out(steps(build).filter((s) => /^actions\/checkout@/.test(s.uses ?? "") && !s.with?.repository).map((s) => s.with))'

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
