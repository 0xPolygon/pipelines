#!/usr/bin/env bash
# Asserts the structure of the Polygon Autofix workflow (ai-platform-polygon-autofix.md,
# compiled by gh-aw into ai-platform-polygon-autofix.lock.yml) and its trigger, so CI fails
# when a change widens what the bot can do or breaks how a consumer calls it:
# a write scope on the agent, a trigger that grants less (or more) than the
# compiled jobs declare, a second required secret, a model that is no longer a
# per-repo input, gh-aw's PR checkout and its base-config restore coming back,
# the notify job gated on detection success again, a weaker push policy, a
# concurrency group the trigger and the agent share, or an unpinned action.
#
# It also pins the gh-aw version the lock file is compiled with. When that
# gh-aw version is available (GH_AW_BIN, or the `gh aw` extension), it
# recompiles the .md in a scratch repository and fails if the result differs
# from the committed lock file. Without it, or with another version (CI
# runners ship an older `gh aw`), that check is skipped; the lock file's own
# activation step still refuses to run a lock that is stale against its .md.
#
# To recompile after editing ai-platform-polygon-autofix.md, from the repository root:
#   gh aw compile ai-platform-polygon-autofix --approve --action-mode action \
#     --action-tag <GH_AW_ACTIONS_SHA below>
#
# Usage: bash scripts/test-polygon-autofix-workflow.sh [md] [lock] [trigger]
# Requires: bash, git, node, and the repo's devDependencies installed
# (`pnpm install`), for the `yaml` parser.
set -uo pipefail

# gh-aw release the lock file is compiled with, and the github/gh-aw-actions
# commit of that release (passed as --action-tag so the lock pins it).
GH_AW_VERSION="v1.4.8"
GH_AW_ACTIONS_SHA="77d9990c6365a3aec005be071518ac236abafce5"

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SOURCE="${1:-$REPO_ROOT/.github/workflows/ai-platform-polygon-autofix.md}"
LOCK="${2:-$REPO_ROOT/.github/workflows/ai-platform-polygon-autofix.lock.yml}"
TRIGGER="${3:-$REPO_ROOT/.github/workflows/ai-platform-polygon-autofix-trigger.yml}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); echo "PASS: $1"; }
fail() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }

for f in "$SOURCE" "$LOCK" "$TRIGGER"; do
  if [ ! -f "$f" ]; then
    fail "file exists ($f)"
    echo "Results: $PASS passed, $FAIL failed"
    exit 1
  fi
done
pass "source, lock file and trigger exist"

# Each check prints "PASS: ..." or "FAIL: ...". Node evaluates them all over
# the parsed files; this script counts the lines.
cd "$REPO_ROOT" || exit 1
RESULTS="$(SOURCE_FILE="$SOURCE" LOCK_FILE="$LOCK" TRIGGER_FILE="$TRIGGER" \
  GH_AW_VERSION="$GH_AW_VERSION" GH_AW_ACTIONS_SHA="$GH_AW_ACTIONS_SHA" \
  node --input-type=module -e '
import { readFileSync } from "node:fs";
import { parse } from "yaml";

// The script sits in a bash single-quoted string: build quotes from Q.
const Q = String.fromCharCode(39);
const env = process.env;
const lockText = readFileSync(env.LOCK_FILE, "utf8");
const lock = parse(lockText);
const trigger = parse(readFileSync(env.TRIGGER_FILE, "utf8"));
const sourceText = readFileSync(env.SOURCE_FILE, "utf8");
const front = parse(sourceText.split(/^---$/m)[1] ?? "");

const out = [];
const check = (name, ok, detail) =>
  out.push(`${ok ? "PASS" : "FAIL"}: ${name}${!ok && detail !== undefined ? ` (${JSON.stringify(detail)})` : ""}`);
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const jobs = lock.jobs ?? {};
const steps = (job) => job?.steps ?? [];
const allSteps = Object.values(jobs).flatMap(steps);
const rank = { none: 0, read: 1, write: 2 };

// Escaped JSON blobs (safe-outputs handler config, AWF config) live inside
// run scripts. Unescape once and cut objects out by brace matching.
const flat = lockText.replace(/\\"/g, "\"");
const objectAt = (key) => {
  const start = flat.indexOf(`"${key}":{`);
  if (start < 0) return undefined;
  let i = flat.indexOf("{", start), depth = 0;
  for (let j = i; j < flat.length; j++) {
    if (flat[j] === "{") depth++;
    else if (flat[j] === "}" && --depth === 0) {
      // Shell references such as ${GH_AW_MAX_AI_CREDITS} stand in for numbers.
      const text = flat.slice(i, j + 1).replace(/\$\{[A-Z0-9_]+\}/g, "0");
      try { return JSON.parse(text); } catch { return undefined; }
    }
  }
  return undefined;
};

// ---- compiled workflow interface -------------------------------------
check("lock: on is workflow_call only", eq(Object.keys(lock.on ?? {}), ["workflow_call"]), Object.keys(lock.on ?? {}));
const call = lock.on?.workflow_call ?? {};
const secrets = call.secrets ?? {};
check("lock: OPENROUTER_API_KEY is a required secret", secrets.OPENROUTER_API_KEY?.required === true);
const otherRequired = Object.entries(secrets).filter(([k, v]) => k !== "OPENROUTER_API_KEY" && v?.required !== false).map(([k]) => k);
check("lock: no other secret is required", otherRequired.length === 0, otherRequired);
for (const input of ["model", "detection_model"]) {
  const i = call.inputs?.[input];
  check(`lock: ${input} is a required string input with no default`, i?.required === true && i?.type === "string" && i?.default === undefined, i);
}
check("lock: no max_ai_credits input (gh-aw ignores expressions there)", call.inputs?.max_ai_credits === undefined);

// ---- agent: read-only, OpenRouter, bare Pi ---------------------------
const agent = jobs.agent ?? {};
const agentWrites = Object.entries(agent.permissions ?? {}).filter(([, v]) => v === "write").map(([k]) => k);
check("agent: token has no write scope", agentWrites.length === 0, agentWrites);
const piStep = steps(agent).find((s) => s.env?.GH_AW_PI_MODEL !== undefined);
check("agent: Pi model is openrouter/<model input>", piStep?.env?.GH_AW_PI_MODEL === "openrouter/${{ inputs.model }}", piStep?.env?.GH_AW_PI_MODEL);
check("agent: OpenAI-compatible endpoint is OpenRouter", piStep?.env?.OPENAI_BASE_URL === "https://openrouter.ai/api/v1", piStep?.env?.OPENAI_BASE_URL);
check("agent: API key comes from OPENROUTER_API_KEY", piStep?.env?.OPENAI_API_KEY === "${{ secrets.OPENROUTER_API_KEY }}", piStep?.env?.OPENAI_API_KEY);
const piRun = String(piStep?.run ?? "");
check("agent: Pi runs bare (no repo context, skills or extensions)", ["--no-context-files", "--no-skills", "--no-extensions", "--no-prompt-templates"].every((f) => piRun.includes(f)));
const agentProxy = objectAt("apiProxy");
check("agent: API proxy targets openrouter.ai", agentProxy?.targets?.openai?.host === "openrouter.ai", agentProxy?.targets);
check("agent: API proxy prices unknown models", agentProxy?.defaultAiCreditsPricing?.input > 0 && agentProxy?.defaultAiCreditsPricing?.output > 0, agentProxy?.defaultAiCreditsPricing);
const checkout = steps(agent).find((s) => String(s.uses ?? "").startsWith("actions/checkout@"));
check("agent: checks out the PR branch resolve approved", checkout?.with?.ref === "${{ needs.resolve.outputs.head_ref }}", checkout?.with?.ref);
const verify = steps(agent).find((s) => s.name === "Verify the checked-out pull request head");
check("agent: verifies the checked-out head before the model runs", verify?.env?.HEAD_SHA === "${{ needs.resolve.outputs.head_sha }}" && /rev-parse HEAD\)" = "\$HEAD_SHA"/.test(String(verify?.run ?? "")));
const removed = allSteps.map((s) => s.name).filter((n) => ["Checkout PR branch", "Restore agent config folders from base branch", "Save agent config folders for base branch restoration"].includes(n));
check("lock: gh-aw PR checkout and base-config restore are off (checkout.pull-request: false)", removed.length === 0, removed);

// ---- one run per PR, without sharing the trigger group ----------------
const agentGroup = String(agent.concurrency?.group ?? "");
check("agent: concurrency is per pull request", agentGroup === "polygon-autofix-pr-${{ needs.resolve.outputs.pr_number }}", agentGroup);
check("agent: pending runs queue instead of replacing each other", agent.concurrency?.queue === "max", agent.concurrency);
// Job-level, so events the job `if:` drops never enter the queue.
const triggerConcurrency = trigger.jobs?.["polygon-autofix"]?.concurrency ?? {};
const triggerGroup = String(triggerConcurrency.group ?? "");
check("trigger: no workflow-level concurrency (filtered events must not queue)", trigger.concurrency === undefined, trigger.concurrency);
check("trigger: concurrency is per branch", triggerGroup.startsWith("polygon-autofix-branch-${{ ") && /head_branch/.test(triggerGroup), triggerGroup);
check("trigger: concurrency never cancels a running fix", triggerConcurrency["cancel-in-progress"] === false);
check("trigger: pending runs queue instead of replacing each other", triggerConcurrency.queue === "max", triggerConcurrency);

// ---- detection gates the push -----------------------------------------
const detect = steps(jobs.detection).find((s) => s.env?.COPILOT_MODEL !== undefined);
check("detection: model is the detection_model input", detect?.env?.COPILOT_MODEL === "${{ inputs.detection_model }}", detect?.env?.COPILOT_MODEL);
check("detection: Copilot BYOK points at OpenRouter", detect?.env?.COPILOT_PROVIDER_BASE_URL === "https://openrouter.ai/api/v1" && detect?.env?.COPILOT_PROVIDER_API_KEY === "${{ secrets.OPENROUTER_API_KEY }}");
const so = jobs.safe_outputs ?? {};
check("safe_outputs: needs detection", (so.needs ?? []).includes("detection"));
check("safe_outputs: runs only when detection succeeded", String(so.if ?? "").includes(`needs.detection.result == ${Q}success${Q}`), so.if);

// ---- push policy ------------------------------------------------------
const push = objectAt("push_to_pull_request_branch");
check("push: protected files blocked", push?.protected_files_policy === "blocked", push?.protected_files_policy);
check("push: top-level dot-folders protected", push?.protect_top_level_dot_folders === true);
check("push: CODEOWNERS and lockfiles protected", ["CODEOWNERS", "package.json", "pnpm-lock.yaml", "go.mod"].every((f) => (push?.protected_files ?? []).includes(f)));
check("push: one push, no fallback pull request", push?.max === 1 && push?.fallback_as_pull_request === false, { max: push?.max, fallback: push?.fallback_as_pull_request });
check("push: commit titles carry the attempt tag (am format)", push?.patch_format === "am" && push?.commit_title_suffix === " [polygon-autofix]", { format: push?.patch_format, suffix: push?.commit_title_suffix });
check("push: targets the PR resolve chose", push?.target === "${{ needs.resolve.outputs.pr_number }}", push?.target);
const labels = objectAt("add_labels");
check("labels: only ai-needs-human", eq(labels?.allowed, ["ai-needs-human"]), labels?.allowed);

// ---- resolve and notify agree with the push policy --------------------
const resolveEnv = steps(jobs.resolve).find((s) => s.env?.ATTEMPT_TAG !== undefined)?.env ?? {};
check("resolve: attempt tag matches the commit suffix", resolveEnv.ATTEMPT_TAG === "[polygon-autofix]", resolveEnv.ATTEMPT_TAG);
check("resolve: stop label is ai-needs-human", resolveEnv.STOP_LABEL === "ai-needs-human", resolveEnv.STOP_LABEL);
const resolveScript = String(steps(jobs.resolve).find((s) => s.env?.ATTEMPT_TAG !== undefined)?.with?.script ?? "");
const reviewBlock = resolveScript.split(`if (out.mode === ${Q}review-feedback${Q}) {`)[1]?.split("if (!isSha(expectedSha)")[0] ?? "";
check("resolve: a review is fixed on the live head", reviewBlock.includes("expectedSha = pr.head.sha;"));
check("resolve: a dismissed or since-approved review is skipped", resolveScript.includes(`current.state === ${Q}DISMISSED${Q}`) && resolveScript.includes(`r.state === ${Q}APPROVED${Q}`));
const dedupeAt = resolveScript.indexOf("listJobsForWorkflowRun");
check("resolve: a review is skipped only when an earlier review run read it (check-fix runs and commit dates do not count)",
  resolveScript.includes(`event: ${Q}pull_request_review${Q}`) && resolveScript.includes("Date.parse(j.started_at) > submitted") &&
  !/commit\.(author|committer)\??\.date/.test(resolveScript) && dedupeAt > 0 && dedupeAt < resolveScript.indexOf("attempts >= max"));
check("resolve: can read Actions runs for the review dedupe", jobs.resolve?.permissions?.actions === "read", jobs.resolve?.permissions);
check("prompt: asks for exactly one commit (CI re-runs only for a one-commit push)", sourceText.includes("make exactly one commit"));
check("prompt: forbids the manifests the push policy does not block", ["Cargo.toml", "Cargo.lock", "foundry.toml", "remappings.txt", "pnpm-workspace.yaml"].every((f) => sourceText.includes(`\`${f}\``)) && sourceText.includes("dot-file in a subdirectory"));
const notify = jobs.notify ?? {};
const notifyIf = String(notify.if ?? "");
check("notify: not gated on detection success (detection-gate: status-only)", !notifyIf.includes("detection_success") && !/^\s*\$\{\{\s*needs\.detection\.result == .success./.test(notifyIf), notifyIf);
check("notify: fires on agent, detection or push failure", [`needs.agent.result == ${Q}failure${Q}`, `needs.detection.result == ${Q}failure${Q}`, "code_push_failure_count"].every((c) => notifyIf.includes(c)));
check("notify: an unset push count is not a failure", notifyIf.includes(`code_push_failure_count != ${Q}${Q}`), notifyIf);
const notifyScript = String(steps(notify).find((s) => s.name === "Comment and apply the kill-switch label")?.with?.script ?? "");
check("notify: stands down when the PR head moved", notifyScript.includes("pr.head.sha !== process.env.HEAD_SHA"));
check("notify: applies the same stop label", notifyScript.includes(`labels: [${Q}ai-needs-human${Q}]`));

// ---- trigger ----------------------------------------------------------
check("trigger: top-level permissions are empty", eq(trigger.permissions, {}), trigger.permissions);
check("trigger: events are review, workflow_run and check_suite", eq(Object.keys(trigger.on ?? {}).sort(), ["check_suite", "pull_request_review", "workflow_run"]), Object.keys(trigger.on ?? {}));
const tjobs = Object.entries(trigger.jobs ?? {});
const [tname, tjob] = tjobs[0] ?? [];
check("trigger: one job, polygon-autofix", tjobs.length === 1 && tname === "polygon-autofix", tjobs.map(([n]) => n));
check("trigger: calls the compiled lock file", tjob?.uses === "./.github/workflows/ai-platform-polygon-autofix.lock.yml", tjob?.uses);
const tif = String(tjob?.if ?? "");
check("trigger: inert in this repository", tif.startsWith(`github.repository != ${Q}0xPolygon/pipelines${Q} && (`), tif);
// The filter must stay looser than resolve: it only drops events resolve
// would skip anyway (approvals, plain comments, passing checks).
const filters = [
  `github.event.review.state == ${Q}changes_requested${Q}`,
  `github.event.review.user.login == ${Q}claude[bot]${Q}`,
  `startsWith(github.event.review.body, ${Q}Changes needed:${Q})`,
  `github.event.workflow_run.conclusion == ${Q}failure${Q}`,
  `github.event.check_suite.conclusion == ${Q}failure${Q}`,
];
check("trigger: drops only events resolve skips", filters.every((f) => tif.includes(f)), filters.filter((f) => !tif.includes(f)));
check("trigger: passes OPENROUTER_API_KEY and GH_AW_CI_TRIGGER_TOKEN only", eq(Object.keys(tjob?.secrets ?? {}).sort(), ["GH_AW_CI_TRIGGER_TOKEN", "OPENROUTER_API_KEY"]), tjob?.secrets);
check("lock: GH_AW_CI_TRIGGER_TOKEN is an optional secret", secrets.GH_AW_CI_TRIGGER_TOKEN?.required === false, secrets.GH_AW_CI_TRIGGER_TOKEN);
check("trigger: sets both models", Boolean(tjob?.with?.model) && Boolean(tjob?.with?.detection_model), tjob?.with);
const union = {};
for (const job of Object.values(jobs)) {
  for (const [scope, level] of Object.entries(job.permissions ?? {})) {
    if ((rank[level] ?? 0) > (rank[union[scope]] ?? 0)) union[scope] = level;
  }
}
const sorted = (o) => Object.fromEntries(Object.entries(o ?? {}).sort());
check("trigger: job permissions equal the compiled jobs union (startup_failure otherwise)", eq(sorted(tjob?.permissions), sorted(union)), { trigger: sorted(tjob?.permissions), union: sorted(union) });

// ---- pins and versions ------------------------------------------------
const unpinned = allSteps.map((s) => s.uses).filter((u) => u && !u.startsWith("./") && !/@[0-9a-f]{40}(\s|$)/.test(u));
check("lock: every action pinned to a full commit SHA", unpinned.length === 0, unpinned);
const meta = JSON.parse((lockText.match(/^# gh-aw-metadata: (.*)$/m) ?? [])[1] ?? "{}");
check("lock: compiled with the pinned gh-aw version", meta.compiler_version === env.GH_AW_VERSION, meta.compiler_version);
const manifest = JSON.parse((lockText.match(/^# gh-aw-manifest: (.*)$/m) ?? [])[1] ?? "{}");
const setup = (manifest.actions ?? []).find((a) => a.repo === "github/gh-aw-actions/setup");
check("lock: gh-aw-actions setup pinned to the release commit", setup?.sha === env.GH_AW_ACTIONS_SHA, setup?.sha);
check("source: frontmatter keeps checkout.pull-request false", front.checkout?.["pull-request"] === false);
check("source: notify keeps detection-gate status-only", front.jobs?.notify?.["detection-gate"] === "status-only");

console.log(out.join("\n"));
' 2>&1)"
echo "$RESULTS"
PASS=$((PASS + $(grep -c '^PASS: ' <<<"$RESULTS")))
FAIL=$((FAIL + $(grep -c '^FAIL: ' <<<"$RESULTS")))
if ! grep -qE '^(PASS|FAIL): ' <<<"$RESULTS"; then
  fail "structural checks ran"
fi

# ---- lock file in sync with its source ----------------------------------
# GH_AW_BIN names a gh-aw to use and must be the pinned version. Otherwise a
# `gh aw` extension is used only at the pinned version: CI runners ship their
# own, older one, which compiles differently and proves nothing here.
gh_aw_version() { "$@" version 2>/dev/null | grep -oE 'v[0-9]+\.[0-9]+\.[0-9]+' | head -1; }
GH_AW=()
if [ -n "${GH_AW_BIN:-}" ]; then
  GH_AW=("$GH_AW_BIN")
  FOUND="$(gh_aw_version "$GH_AW_BIN")"
  if [ "$FOUND" != "$GH_AW_VERSION" ]; then
    fail "lock file in sync with source (GH_AW_BIN is gh-aw ${FOUND:-unknown}, want $GH_AW_VERSION)"
    GH_AW=()
  fi
elif FOUND="$(gh_aw_version gh aw)" && [ -n "$FOUND" ]; then
  if [ "$FOUND" = "$GH_AW_VERSION" ]; then
    GH_AW=(gh aw)
  else
    echo "SKIP: lock file in sync with source (gh aw is $FOUND, want $GH_AW_VERSION; set GH_AW_BIN to run it)"
  fi
else
  echo "SKIP: lock file in sync with source (no gh-aw; set GH_AW_BIN or install the gh aw extension $GH_AW_VERSION)"
fi
if [ "${#GH_AW[@]}" -gt 0 ]; then
  mkdir -p "$WORK/repo/.github/workflows"
  cp "$SOURCE" "$WORK/repo/.github/workflows/ai-platform-polygon-autofix.md"
  if (cd "$WORK/repo" && git init -q &&
    "${GH_AW[@]}" compile ai-platform-polygon-autofix --approve --action-mode action \
      --action-tag "$GH_AW_ACTIONS_SHA" >"$WORK/compile.log" 2>&1); then
    if diff -q "$WORK/repo/.github/workflows/ai-platform-polygon-autofix.lock.yml" "$LOCK" >/dev/null; then
      pass "lock file in sync with source"
    else
      fail "lock file in sync with source (recompile: see the header of this script)"
    fi
  else
    fail "lock file in sync with source (gh-aw compile failed: $(tail -3 "$WORK/compile.log"))"
  fi
fi

echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
