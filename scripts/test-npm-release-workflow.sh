#!/usr/bin/env bash
# Asserts the structure of the npm release workflow and its trigger, so CI
# fails when a change weakens the publish boundary (OIDC scope, approval
# environment, caller code in the publishing job, cache restores, unpinned
# actions). Text checks strip comment lines before matching; structural
# checks parse the workflow with the `yaml` devDependency.
#
# Usage: bash scripts/test-npm-release-workflow.sh [workflow-file] [trigger-file]
# Requires: bash, awk, grep, node, and the repo's devDependencies installed
# (`pnpm install`), for the `yaml` parser.
set -uo pipefail

# --- Expected shape. Change these in one place when jobs are added. ---
EXPECTED_JOBS="version build collect-tags attest publish-preflight publish finalize snapshot"
# Jobs that may hold `id-token: write`, sorted, space separated.
EXPECTED_ID_TOKEN_JOBS="attest publish snapshot"
# Jobs that must run release-guard, and jobs that must not.
GUARDED_JOBS="version collect-tags attest publish finalize"
UNGUARDED_JOBS="snapshot"

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REL="${1:-$REPO_ROOT/.github/workflows/apps-npm-release.yml}"
TRIG="${2:-$REPO_ROOT/.github/workflows/apps-npm-release-trigger.yml}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); echo "PASS: $1"; }
fail() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }
check() { # check DESCRIPTION CONDITION_EXIT_CODE [DETAIL]
  if [ "$2" -eq 0 ]; then pass "$1"; else fail "$1${3:+ ($3)}"; fi
}

if [ ! -f "$REL" ] || [ ! -f "$TRIG" ]; then
  fail "workflow and trigger files exist ($REL, $TRIG)"
  echo "Results: $PASS passed, $FAIL failed"
  exit 1
fi
pass "workflow and trigger files exist"
[ "$(basename "$REL")" = "apps-npm-release.yml" ] || [ -n "${1:-}" ]
check "workflow file keeps its exact name" $? "$(basename "$REL")"

# Comment-only lines removed; everything below works on these copies.
strip() { grep -vE '^[[:space:]]*#' "$1"; }
strip "$REL" >"$WORK/rel.yml"
strip "$TRIG" >"$WORK/trig.yml"

job_names() { awk '/^jobs:/{j=1;next} j&&/^  [a-z][a-z0-9_-]*:$/{sub(/:$/,"");print $1}' "$WORK/rel.yml"; }
job_block() { awk -v n="$1" '/^jobs:/{j=1;next} j&&/^  [a-z][a-z0-9_-]*:$/{cur=$1;sub(/:$/,"",cur)} j&&cur==n{print}' "$WORK/rel.yml"; }

# --- Job set ---
actual_jobs="$(job_names | tr '\n' ' ' | sed 's/ $//')"
[ "$actual_jobs" = "$EXPECTED_JOBS" ]
check "jobs are: $EXPECTED_JOBS" $? "got: $actual_jobs"

# --- No cache anywhere ---
! grep -nE '^[[:space:]]*(-[[:space:]]*)?cache:|actions/cache' "$WORK/rel.yml" >"$WORK/out"
check "no cache: input and no actions/cache" $? "$(head -3 "$WORK/out" | tr '\n' ';')"

# --- id-token placement ---
actual_idt="$(awk '/^jobs:/{j=1;next} j&&/^  [a-z][a-z0-9_-]*:$/{job=$1;sub(/:$/,"",job)} j&&/^[[:space:]]+id-token: write/{print job}' "$WORK/rel.yml" | sort -u | tr '\n' ' ' | sed 's/ $//')"
[ "$actual_idt" = "$EXPECTED_ID_TOKEN_JOBS" ]
check "id-token: write only in: $EXPECTED_ID_TOKEN_JOBS" $? "got: $actual_idt"

# --- Every job has its own permissions block ---
missing=""
for j in $(job_names); do
  block="$(job_block "$j")"
  grep -qE '^    permissions:' <<<"$block" || missing="$missing $j"
done
[ -z "$missing" ]
check "every job declares permissions:" $? "missing:$missing"

# --- Release guard placement ---
bad=""
for j in $GUARDED_JOBS; do
  block="$(job_block "$j")"
  grep -qE 'uses: \./.*release-guard' <<<"$block" || bad="$bad $j(missing)"
done
for j in $UNGUARDED_JOBS; do
  block="$(job_block "$j")"
  ! grep -qE 'release-guard' <<<"$block" || bad="$bad $j(present)"
done
[ -z "$bad" ]
check "release-guard in [$GUARDED_JOBS], not in [$UNGUARDED_JOBS]" $? "$bad"

# --- publish job: approval gate, no caller code ---
PUB="$WORK/publish.yml"
job_block publish >"$PUB"
grep -qE '^    environment: npm-publish$' "$PUB"
check "publish has environment: npm-publish" $?
! grep -qE 'pnpm/action-setup' "$PUB"
check "publish does not set up pnpm" $?
! grep -qE 'pnpm install' "$PUB"
check "publish does not run pnpm install" $?
# Every checkout in publish must be the workflow's own repository into .pipelines.
awk '
  function flush() { if (inco && !(own && dst)) bad=1; inco=0; own=0; dst=0 }
  /^      - /{ flush(); if ($0 ~ /actions\/checkout@/) inco=1 }
  inco && /job\.workflow_repository/ { own=1 }
  inco && /^[[:space:]]+path: \.pipelines$/ { dst=1 }
  END { flush(); exit bad }' "$PUB"
check "publish checks out only the workflow's own repository into .pipelines" $?
grep -qE "node-version: '?[0-9]+\.[0-9]+\.[0-9]+'?[[:space:]]*$" "$PUB"
check "publish setup-node uses an exact x.y.z node-version" $?
grep -qE '^[[:space:]]+check-latest: false$' "$PUB"
check "publish setup-node has check-latest: false" $?

# --- attest job: no caller code, no install; publish and finalize wait for it ---
# Blocks are captured into files first: `job_block | grep -q` under pipefail
# can SIGPIPE the producer on a large block and report a false failure.
ATT="$WORK/attest.yml"
job_block attest >"$ATT"
! grep -qE 'pnpm/action-setup|pnpm install|actions/setup-node|pnpm exec|npm (ci|install)' "$ATT"
check "attest does not set up pnpm or node, or install" $?
awk '
  function flush() { if (inco && !(own && dst)) bad=1; inco=0; own=0; dst=0 }
  /^      - /{ flush(); if ($0 ~ /actions\/checkout@/) inco=1 }
  inco && /job\.workflow_repository/ { own=1 }
  inco && /^[[:space:]]+path: \.pipelines$/ { dst=1 }
  END { flush(); exit bad }' "$ATT"
check "attest checks out only the workflow's own repository into .pipelines" $?
! grep -qE '^[[:space:]]+run:' "$ATT"
check "attest runs no shell step (no repository script)" $?
grep -qE '^    needs: \[version, build\]$' "$ATT"
check "attest needs [version, build]" $?
grep -qE '^    needs: \[version, build, collect-tags, attest, publish-preflight\]$' "$PUB"
check "publish needs [version, build, collect-tags, attest, publish-preflight]" $?
grep -qE '^      attestations: read( #.*)?$' "$PUB"
check "publish has attestations: read" $?

# --- finalize tags services-only releases without approval (publish skipped) ---
job_block finalize | awk '/^    if:/{f=1;next} f&&/^    [a-z-]+:/{f=0} f' >"$WORK/final-if"
grep -qF "needs.publish.result == 'skipped'" "$WORK/final-if"
check "finalize if: accepts needs.publish.result == 'skipped'" $?

# --- No inherited secrets, no unpinned actions, no fetched tools ---
! grep -nE 'secrets: inherit' "$WORK/rel.yml" "$WORK/trig.yml" >"$WORK/out"
check "no secrets: inherit" $? "$(head -2 "$WORK/out" | tr '\n' ';')"

# Comments are needed for the pin check, so use the raw files.
unpinned=""
while IFS= read -r line; do
  case "$line" in *"uses: ./"*) continue ;; esac
  echo "$line" | grep -qE '@[0-9a-f]{40} # v[0-9]+\.[0-9]+\.[0-9]+' || unpinned="$unpinned [$(echo "$line" | sed 's/^[[:space:]]*//')]"
done < <(grep -hE '^[[:space:]]*-?[[:space:]]*uses:' "$REL" "$TRIG")
[ -z "$unpinned" ]
check "every third-party uses: has a 40-hex SHA and a # vX.Y.Z comment" $? "$unpinned"

! grep -nE 'pnpm dlx|npx |(^|[^p])npm exec' "$WORK/rel.yml" >"$WORK/out"
check "no pnpm dlx, npx or npm exec" $? "$(head -2 "$WORK/out" | tr '\n' ';')"

# --- Parsed checks (YAML parser, so quoting and layout cannot hide a change) ---
YAML_DIR="$REPO_ROOT/node_modules/yaml"
if [ ! -f "$YAML_DIR/package.json" ]; then
  fail "yaml parser available (run pnpm install)"
else
  node - "$YAML_DIR" "$REL" "$REPO_ROOT" "$TRIG" >"$WORK/parsed.out" 2>&1 <<'NODE'
const [yamlDir, relPath, repoRoot, trigPath] = process.argv.slice(2);
const fs = require('node:fs');
const path = require('node:path');
const YAML = require(yamlDir);
const out = [];
const check = (desc, ok, detail = '') =>
  out.push(`${ok ? 'PASS' : 'FAIL'}: ${desc}${ok || !detail ? '' : ` (${detail})`}`);
const wf = YAML.parse(fs.readFileSync(relPath, 'utf8'));
const jobs = wf.jobs ?? {};
const norm = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const json = (v) => JSON.stringify(v ?? null);
const stepUses = (step) => (typeof step.uses === 'string' ? step.uses.split('@')[0] : undefined);

// Permissions: block mappings only, no write-all, id-token only where expected.
check('workflow-level permissions is an empty mapping', isMap(wf.permissions) && Object.keys(wf.permissions).length === 0);
const badPerm = Object.entries(jobs)
  .filter(([, j]) => !isMap(j.permissions))
  .map(([n]) => n);
check('every job permissions is a block mapping (no write-all / read-all string)', badPerm.length === 0, badPerm.join(' '));
const idTokenJobs = Object.entries(jobs)
  .filter(([, j]) => isMap(j.permissions) && 'id-token' in j.permissions)
  .map(([n]) => n)
  .sort()
  .join(' ');
check('id-token permission only in: attest publish snapshot', idTokenJobs === 'attest publish snapshot', idTokenJobs);
check('no job requests id-token other than write', Object.values(jobs).every((j) => !isMap(j.permissions) || !('id-token' in j.permissions) || j.permissions['id-token'] === 'write'));

// Exact job conditions and needs.
const expectedIf = {
  version: "inputs.snapshot_tag == ''",
  build: "inputs.snapshot_tag == '' && needs.version.outputs.has_changesets == 'false'",
  publish:
    "${{ !cancelled() && inputs.snapshot_tag == '' && needs.build.result == 'success' && needs.build.outputs.has_tarballs == 'true' && needs.attest.result == 'success' && needs.publish-preflight.result == 'success' && ((needs.version.outputs.cli_major == '3' && needs.collect-tags.result == 'success') || (needs.version.outputs.cli_major == '2' && needs.collect-tags.result == 'skipped')) }}",
  attest: "inputs.snapshot_tag == '' && needs.build.outputs.has_tarballs == 'true'",
  'publish-preflight': "inputs.snapshot_tag == '' && needs.build.outputs.has_tarballs == 'true'",
  'collect-tags':
    "inputs.snapshot_tag == '' && needs.version.outputs.has_changesets == 'false' && needs.version.outputs.cli_major == '3'",
  finalize:
    "always() && inputs.snapshot_tag == '' && needs.version.outputs.has_changesets == 'false' && needs.build.result == 'success' && (needs.collect-tags.result == 'success' || needs.version.outputs.cli_major != '3') && ((needs.build.outputs.has_tarballs == 'true' && needs.attest.result == 'success' && needs.publish.result == 'success') || (needs.build.outputs.has_tarballs == 'false' && needs.attest.result == 'skipped' && needs.publish.result == 'skipped'))",
  snapshot: "inputs.snapshot_tag != ''"
};
for (const [name, want] of Object.entries(expectedIf)) {
  check(`${name} if: is exactly the expected condition`, norm(jobs[name]?.if) === want, norm(jobs[name]?.if));
}
const expectedNeeds = { version: [], build: ['version'], 'collect-tags': ['version', 'build'], attest: ['version', 'build'], 'publish-preflight': ['version', 'build'], publish: ['version', 'build', 'collect-tags', 'attest', 'publish-preflight'], finalize: ['version', 'build', 'collect-tags', 'attest', 'publish'], snapshot: [] };
for (const [name, want] of Object.entries(expectedNeeds)) {
  const have = [].concat(jobs[name]?.needs ?? []);
  check(`${name} needs: [${want.join(', ')}]`, json(have) === json(want), json(have));
}

// publish holds id-token and is irreversible: it must wait for collect-tags,
// use !cancelled() (never always()), and on 3.x accept only a successful
// collect-tags. The truth table evaluates the exact expression shape.
const pubIf = norm(jobs.publish?.if).replace(/^\$\{\{\s*/, '').replace(/\s*\}\}$/, '');
check('publish if: uses !cancelled() and not always()', pubIf.includes('!cancelled()') && !pubIf.includes('always()'), pubIf);
const evalPublishIf = (expr, ctx) => {
  const p = expr.replace(/^!cancelled\(\)\s*&&\s*/, '');
  const atoms = {
    "inputs.snapshot_tag == ''": ctx.snapshot === '',
    "needs.build.result == 'success'": ctx.build === 'success',
    "needs.build.outputs.has_tarballs == 'true'": ctx.tarballs === 'true',
    "needs.version.outputs.cli_major == '3'": ctx.major === '3',
    "needs.version.outputs.cli_major == '2'": ctx.major === '2',
    "needs.collect-tags.result == 'success'": ctx.collect === 'success',
    "needs.collect-tags.result == 'skipped'": ctx.collect === 'skipped',
    "needs.attest.result == 'success'": (ctx.attest ?? 'success') === 'success',
    "needs.publish-preflight.result == 'success'": (ctx.preflight ?? 'success') === 'success'
  };
  let js = p;
  for (const [a, v] of Object.entries(atoms)) js = js.split(a).join(String(v));
  if (!/^[truefalse&|() ]+$/.test(js)) throw new Error(`unrecognised term in publish if: ${js}`);
  return Function(`return (${js})`)();
};
try {
  const rows = [];
  for (const major of ['2', '3']) {
    for (const collect of ['success', 'skipped', 'failure', 'cancelled']) {
      if (evalPublishIf(pubIf, { snapshot: '', build: 'success', tarballs: 'true', major, collect })) rows.push(`${major}/${collect}`);
    }
  }
  check('publish if: true only for (3, success) and (2, skipped)', json(rows.sort()) === json(['2/skipped', '3/success']), rows.join(', '));
  check("publish if: on 3.x a skipped collect-tags does not satisfy it", !evalPublishIf(pubIf, { snapshot: '', build: 'success', tarballs: 'true', major: '3', collect: 'skipped' }));
  check('publish if: an attest that did not succeed never satisfies it', ['2', '3'].every((major) => ['failure', 'cancelled', 'skipped'].every((attest) => !evalPublishIf(pubIf, { snapshot: '', build: 'success', tarballs: 'true', major, collect: major === '3' ? 'success' : 'skipped', attest }))));
  check('publish if: a publish-preflight that did not succeed never satisfies it', ['2', '3'].every((major) => ['failure', 'cancelled', 'skipped'].every((preflight) => !evalPublishIf(pubIf, { snapshot: '', build: 'success', tarballs: 'true', major, collect: major === '3' ? 'success' : 'skipped', preflight }))));
  check('publish if: a build that did not succeed never satisfies it', ['2', '3'].every((major) => ['failure', 'cancelled', 'skipped'].every((build) => !evalPublishIf(pubIf, { snapshot: '', build, tarballs: 'true', major, collect: major === '3' ? 'success' : 'skipped' }))));
} catch (e) {
  check('publish if: truth table evaluates', false, String(e.message));
}

// finalize (tag + GitHub Release) must be unreachable once publish failed,
// including a failed registry read-back. The only publish outcomes its
// condition may accept are success, or skipped when the build packed nothing.
const finalIf = norm(jobs.finalize?.if);
const publishTests = [...finalIf.matchAll(/needs\.publish\.result\s*(==|!=)\s*'([a-z]+)'/g)].map((m) => `${m[1]} ${m[2]}`).sort();
check('finalize if: tests publish only for == success and == skipped', json(publishTests) === json(['== skipped', '== success']), publishTests.join(', '));
check('finalize if: publish skipped is accepted only with has_tarballs == false and attest skipped', /needs\.build\.outputs\.has_tarballs == 'false' && needs\.attest\.result == 'skipped' && needs\.publish\.result == 'skipped'/.test(finalIf));
check('finalize if: publish success requires has_tarballs == true and attest success', /needs\.build\.outputs\.has_tarballs == 'true' && needs\.attest\.result == 'success' && needs\.publish\.result == 'success'/.test(finalIf));
const attestTests = [...finalIf.matchAll(/needs\.attest\.result\s*(==|!=)\s*'([a-z]+)'/g)].map((m) => `${m[1]} ${m[2]}`).sort();
check('finalize if: tests attest only for == success and == skipped', json(attestTests) === json(['== skipped', '== success']), attestTests.join(', '));
check('publish timeout-minutes covers the registry read-back window (>= 20)', Number(jobs.publish?.['timeout-minutes']) >= 20, String(jobs.publish?.['timeout-minutes']));
check('finalize needs attest and publish', ['attest', 'publish'].every((n) => [].concat(jobs.finalize?.needs ?? []).includes(n)));

// Nothing may continue past a failure.
const coe = [];
for (const [name, j] of Object.entries(jobs)) {
  if ('continue-on-error' in j) coe.push(name);
  for (const [i, step] of (j.steps ?? []).entries()) if ('continue-on-error' in step) coe.push(`${name}[${i}]`);
}
check('no continue-on-error on any job or step', coe.length === 0, coe.join(' '));

// Secrets: the app key and token minting are confined to version and finalize.
const keyJobs = Object.entries(jobs)
  .filter(([, j]) => /CHANGESET_RELEASE_BOT_APP_PRIVATE_KEY|create-github-app-token/.test(json(j)))
  .map(([n]) => n)
  .sort()
  .join(' ');
check('app private key and token minting only in: finalize version', keyJobs === 'finalize version', keyJobs);
const secretJobs = ['build', 'collect-tags', 'attest', 'publish', 'snapshot'].filter((n) => /secrets\./.test(json(jobs[n])));
check('build, collect-tags, attest, publish and snapshot reference no secrets.*', secretJobs.length === 0, secretJobs.join(' '));
// Snapshot job: the checkout does not persist the job token, and only the two
// steps that fetch (the fetch check and `changeset version`) are given git
// auth; the install and the publish never see the token.
const snap = jobs.snapshot?.steps ?? [];
const snapCheckout = snap.find((st) => stepUses(st) === 'actions/checkout');
check('snapshot checkout sets persist-credentials: false, with no zizmor artipacked suppression', snapCheckout?.with?.['persist-credentials'] === false && !/artipacked/.test(fs.readFileSync(relPath, 'utf8')), json(snapCheckout?.with));
const gitAuth = (st) => /extraheader|GIT_CONFIG_|github\.token|GITHUB_TOKEN/.test(json(st));
const snapAuthed = snap.filter(gitAuth).map((st) => st.name ?? '');
check('snapshot: only the fetch check and Version snapshot carry git auth', json(snapAuthed) === json(['Check git can fetch (changesets deepens this shallow clone)', 'Version snapshot']), json(snapAuthed));
const snapFetchSteps = snap.filter((st) => /extraheader/.test(json(st)));
check('snapshot: both git steps pass the header through GIT_CONFIG_* in their own shell, from the job token', snapFetchSteps.length === 2 && snapFetchSteps.every((st) => st.env?.GITHUB_TOKEN === '${{ github.token }}' && /export GIT_CONFIG_COUNT=1/.test(st.run) && /export GIT_CONFIG_KEY_0='http\.https:\/\/github\.com\/\.extraheader'/.test(st.run) && /export GIT_CONFIG_VALUE_0="AUTHORIZATION: basic \$auth"/.test(st.run) && /::add-mask::\$auth/.test(st.run)), json(snapFetchSteps.map((st) => st.name)));
const snapInstall = snap.filter((st) => /pnpm install/.test(String(st.run ?? '')));
const snapPublish = snap.filter((st) => /changeset publish/.test(String(st.run ?? '')));
check('snapshot: exactly one install and one publish step, neither carrying git auth or the job token', snapInstall.length === 1 && snapPublish.length === 1 && ![...snapInstall, ...snapPublish].some(gitAuth), json([snapInstall.length, snapPublish.length]));
check('snapshot: no job-level env and no step writes the token to GITHUB_ENV or a git config file', !('env' in (jobs.snapshot ?? {})) && !snap.some((st) => /GITHUB_ENV|git config|\.netrc|credential\./.test(String(st.run ?? ''))));
// The token or the header built from it may not leave the step's own process
// by any other route: the step output and state files, or a redirect or tee of
// the token variables into a file (a later step could read it back).
const tokenVar = String.raw`\$\{?(?:auth|GITHUB_TOKEN|GIT_CONFIG_VALUE_0)\b`;
const writesToken = (run) => /GITHUB_OUTPUT|GITHUB_STATE/.test(run) || new RegExp(`(?:>|\\btee\\b)[^\\n]*${tokenVar}|${tokenVar}[^\\n]*(?:>|\\btee\\b)`).test(run);
check('snapshot: no step writes the token to GITHUB_OUTPUT or GITHUB_STATE, or redirects or tees it into a file', !snap.some((st) => writesToken(String(st.run ?? ''))));
// Version job: one checkout of the caller repository, with full history so
// `changeset version` never fetches, no job-level env that carries git auth, and no step of the
// workflow's own that carries or writes a git credential. The changesets/action 1.x step writes its own
// credential inside that step.
const verSteps = jobs.version?.steps ?? [];
const verCallerCheckouts = verSteps.filter((st) => stepUses(st) === 'actions/checkout' && !('repository' in (st.with ?? {})));
check('version: exactly one checkout of the caller repository, with fetch-depth: 0 and persist-credentials: false', verCallerCheckouts.length === 1 && verCallerCheckouts[0].with?.['fetch-depth'] === 0 && verCallerCheckouts[0].with?.['persist-credentials'] === false, json(verCallerCheckouts.map((st) => st.with)));
check('version: no job-level env carries git auth (GIT_CONFIG_*, extraheader)', !/extraheader|GIT_CONFIG_/i.test(json(jobs.version?.env ?? {})), json(jobs.version?.env));
check('version: no step carries git auth or writes it (extraheader, GIT_CONFIG_*, .netrc, git config, credential helper, GITHUB_ENV)', !verSteps.some((st) => /extraheader|GIT_CONFIG_/.test(json(st)) || /GITHUB_ENV|git config|\.netrc|credential\./.test(String(st.run ?? ''))), json(verSteps.filter((st) => /extraheader|GIT_CONFIG_/.test(json(st)) || /GITHUB_ENV|git config|\.netrc|credential\./.test(String(st.run ?? ''))).map((st) => st.name ?? st.uses)));
check('no job-level or step-level env in build and publish', ['build', 'publish'].every((n) => !('env' in (jobs[n] ?? {})) && (jobs[n]?.steps ?? []).every((st) => !('env' in st))));

// Guard: first release-guard step precedes anything that mints a token or publishes.
for (const name of ['version', 'collect-tags', 'attest', 'publish', 'finalize']) {
  const steps = jobs[name]?.steps ?? [];
  const g = steps.findIndex((st) => stepUses(st)?.endsWith('/release-guard'));
  const risky = steps.findIndex((st) =>
    ['actions/create-github-app-token', 'actions/download-artifact', './.pipelines/.github/actions/npm-publish-tarballs', 'changesets/action'].includes(stepUses(st))
  );
  check(`${name}: release-guard runs unconditionally before token, download and publish steps`, g >= 0 && !('if' in steps[g]) && (risky === -1 || g < risky), `guard at ${g}, first risky at ${risky}`);
}

// Publish: allowlist of steps, in order, with nothing else.
const pubSteps = jobs.publish?.steps ?? [];
const want = ['actions/setup-node', 'actions/checkout', './.pipelines/.github/actions/release-guard', 'actions/download-artifact', './.pipelines/.github/actions/npm-publish-tarballs'];
const have = pubSteps.map(stepUses);
check('publish steps are exactly the allowlist, in order', json(have) === json(want), json(have));
const stepKeys = pubSteps.flatMap((st, i) => Object.keys(st).filter((k) => !['uses', 'with', 'name', 'id'].includes(k)).map((k) => `step${i}.${k}`));
check('publish steps carry only uses/with/name/id (no run, if, env, shell)', stepKeys.length === 0, stepKeys.join(' '));
const jobKeys = Object.keys(jobs.publish ?? {}).filter((k) => !['needs', 'if', 'runs-on', 'timeout-minutes', 'environment', 'concurrency', 'permissions', 'steps'].includes(k));
check('publish job carries only the expected keys', jobKeys.length === 0, jobKeys.join(' '));
check('publish environment is npm-publish', jobs.publish?.environment === 'npm-publish');
const dl = pubSteps.findIndex((st) => stepUses(st) === 'actions/download-artifact');
const pb = pubSteps.findIndex((st) => stepUses(st)?.endsWith('/npm-publish-tarballs'));
check('publish downloads before it publishes', dl >= 0 && pb > dl);
const sn = pubSteps[0]?.with ?? {};
check('publish setup-node: exact node-version, check-latest false, no cache, package-manager-cache absent or false', /^\d+\.\d+\.\d+$/.test(String(sn['node-version'])) && sn['check-latest'] === false && !('cache' in sn) && (!('package-manager-cache' in sn) || sn['package-manager-cache'] === false));

// Attest: holds id-token and attestations: write, so it runs no caller code.
// Allowlist of steps, in order, with nothing else.
const attSteps = jobs.attest?.steps ?? [];
const attWant = ['actions/checkout', './.pipelines/.github/actions/release-guard', 'actions/download-artifact', 'actions/attest-build-provenance'];
const attHave = attSteps.map(stepUses);
check('attest steps are exactly the allowlist, in order', json(attHave) === json(attWant), json(attHave));
const attKeys = attSteps.flatMap((st, i) => Object.keys(st).filter((k) => !['uses', 'with', 'name', 'id'].includes(k)).map((k) => `step${i}.${k}`));
check('attest steps carry only uses/with/name/id (no run, if, env, shell, continue-on-error)', attKeys.length === 0, attKeys.join(' '));
check('attest permissions are exactly id-token: write and attestations: write', json(jobs.attest?.permissions) === json({ 'id-token': 'write', attestations: 'write' }), json(jobs.attest?.permissions));
const attCheckout = attSteps[0]?.with ?? {};
check("attest checkout is the workflow's own repo and commit, sparse (release-guard only), into .pipelines", attCheckout.repository === '${{ job.workflow_repository }}' && attCheckout.ref === '${{ job.workflow_sha }}' && attCheckout.path === '.pipelines' && attCheckout['sparse-checkout'] === '.github/actions/release-guard' && attCheckout['persist-credentials'] === false, json(attCheckout));
check('attest downloads npm-tarballs into the tarball directory', attSteps[2]?.with?.name === 'npm-tarballs' && attSteps[2]?.with?.path === '${{ runner.temp }}/npm-tarballs');
check('attest subject-path is exactly the tarballs', attSteps[3]?.with?.['subject-path'] === '${{ runner.temp }}/npm-tarballs/*.tgz', String(attSteps[3]?.with?.['subject-path']));
const attJobKeys = Object.keys(jobs.attest ?? {}).filter((k) => !['needs', 'if', 'runs-on', 'timeout-minutes', 'permissions', 'steps'].includes(k));
check('attest job carries only the expected keys', attJobKeys.length === 0, attJobKeys.join(' '));
check('publish permissions are exactly id-token: write and attestations: read', json(jobs.publish?.permissions) === json({ 'id-token': 'write', 'attestations': 'read' }), json(jobs.publish?.permissions));
const verifyWith = pubSteps[pb]?.with ?? {};
check('publish verifies attestations: signer workflow from job.workflow_repository, digest from job.workflow_sha', verifyWith['signer-workflow'] === '${{ job.workflow_repository }}/.github/workflows/apps-npm-release.yml' && verifyWith['signer-digest'] === '${{ job.workflow_sha }}', json(verifyWith));
const trigWf = YAML.parse(fs.readFileSync(trigPath, 'utf8'));
const trigCaller = Object.values(trigWf.jobs ?? {}).find((j) => /apps-npm-release\.yml$/.test(String(j?.uses ?? '').split('@')[0]));
check("trigger's calling job grants attestations: write", trigCaller?.permissions?.attestations === 'write', json(trigCaller?.permissions));
check("trigger's calling job grants actions: read (the publish-preflight job reads the npm-publish environment)", trigCaller?.permissions?.actions === 'read', json(trigCaller?.permissions));

// publish-preflight: fail-closed environment check before publish. Holds only
// actions: read, no secret, no install, no id-token, no caller code; it is the
// only job with the actions scope.
const pre = jobs['publish-preflight'] ?? {};
const preSteps = pre.steps ?? [];
check('publish-preflight permissions are exactly actions: read', json(pre.permissions) === json({ actions: 'read' }), json(pre.permissions));
const actionsJobs = Object.entries(jobs).filter(([, j]) => isMap(j.permissions) && 'actions' in j.permissions).map(([n]) => n).join(' ');
check('only publish-preflight declares the actions permission', actionsJobs === 'publish-preflight', actionsJobs);
check("publish if: requires publish-preflight's success", norm(jobs.publish?.if).includes("needs.publish-preflight.result == 'success'"), norm(jobs.publish?.if));
check('publish needs publish-preflight', [].concat(jobs.publish?.needs ?? []).includes('publish-preflight'));
check('publish-preflight has no environment, no secrets, no id-token', !('environment' in pre) && !/secrets\./.test(json(pre)) && !(isMap(pre.permissions) && 'id-token' in pre.permissions));
check('publish-preflight installs nothing and sets up no pnpm or node', !preSteps.some((st) => ['pnpm/action-setup', 'actions/setup-node'].includes(stepUses(st)) || /install|npm |pnpm |npx /.test(String(st.run ?? ''))), json(preSteps.map(stepUses)));
const preCheckouts = preSteps.filter((st) => stepUses(st) === 'actions/checkout');
check("publish-preflight checks out only the workflow's own repository at its own commit (job.workflow_sha) into .pipelines, sparsely and without credentials", preCheckouts.length === 1 && preCheckouts[0].with?.repository === '${{ job.workflow_repository }}' && preCheckouts[0].with?.ref === '${{ job.workflow_sha }}' && preCheckouts[0].with?.path === '.pipelines' && norm(preCheckouts[0].with?.['sparse-checkout']) === 'scripts/check-publish-environment.sh' && preCheckouts[0].with?.['persist-credentials'] === false, json(preCheckouts));
const preRun = preSteps.filter((st) => 'run' in st);
check('publish-preflight runs exactly the environment check script on this repository', preRun.length === 1 && /^bash \.pipelines\/scripts\/check-publish-environment\.sh "\$TARGET_REPOSITORY"$/.test(norm(preRun[0].run)) && json(preRun[0].env) === json({ GH_TOKEN: '${{ github.token }}', TARGET_REPOSITORY: '${{ github.repository }}' }), json(preRun));

// Snapshot tag validation: runs the step's own script for each tag. `latest`
// and `previous` are reserved dist-tags (any letter case); a semver-shaped
// value is rejected; an ordinary tag passes.
const validateStep = (jobs.snapshot?.steps ?? []).find((st) => st.name === 'Validate snapshot_tag');
check('snapshot job has a Validate snapshot_tag step with a script', typeof validateStep?.run === 'string' && validateStep?.shell === 'bash', json(validateStep));
const runValidate = (tag) => {
  const r = require('node:child_process').spawnSync('bash', ['-c', String(validateStep?.run ?? 'exit 99')], { env: { PATH: process.env.PATH, SNAPSHOT_TAG: tag }, encoding: 'utf8' });
  return { code: r.status, out: String(r.stdout) };
};
for (const tag of ['latest', 'LATEST', 'Latest', 'previous', 'PREVIOUS', 'Previous']) {
  const r = runValidate(tag);
  check(`snapshot_tag '${tag}' is rejected as a reserved dist-tag, naming both`, r.code === 1 && /::error[^:]*::/.test(r.out) && r.out.includes("'latest'") && r.out.includes("'previous'"), `exit ${r.code}: ${r.out}`);
}
for (const tag of ['canary', 'pre-3.9.8', 'next-feature-x', 'latest-canary', 'previous2']) {
  const r = runValidate(tag);
  check(`snapshot_tag '${tag}' passes validation`, r.code === 0, `exit ${r.code}: ${r.out}`);
}
check("snapshot_tag '3.9.8' is still rejected as semver-shaped", runValidate('3.9.8').code === 1);

// No dependency cache anywhere (including setup-node's package-manager-cache).
const cacheHits = [];
for (const [name, j] of Object.entries(jobs)) {
  for (const [i, st] of (j.steps ?? []).entries()) {
    const w = st.with ?? {};
    if (stepUses(st) === 'actions/cache' || 'cache' in w || ('package-manager-cache' in w && w['package-manager-cache'] !== false)) cacheHits.push(`${name}[${i}]`);
  }
}
check('no cache restore: no actions/cache, cache:, or package-manager-cache other than false', cacheHits.length === 0, cacheHits.join(' '));

// setup-node v5 and later caches on its own when package.json names a package
// manager, so every setup-node step needs either a pre-v5 pin or an explicit
// opt-out, and never a cache: input. The version is the trailing `# vX.Y.Z`
// comment of the `uses:` line, so this reads the raw text.
const rawLines = fs.readFileSync(relPath, 'utf8').split('\n');
const nodeSteps = Object.entries(jobs).flatMap(([name, j]) => (j.steps ?? []).filter((st) => stepUses(st) === 'actions/setup-node').map((st) => ({ name, st })));
const rawNodeLines = rawLines.filter((l) => /^\s*-?\s*uses:\s*actions\/setup-node@/.test(l));
check('every setup-node step is found in the raw text and the parsed jobs', nodeSteps.length > 0 && nodeSteps.length === rawNodeLines.length, `parsed ${nodeSteps.length}, raw ${rawNodeLines.length}`);
const nodeBad = rawNodeLines.flatMap((line, i) => {
  const major = Number((/#\s*v(\d+)\.\d+\.\d+\s*(?:#.*)?$/.exec(line) ?? [])[1]);
  const w = nodeSteps[i]?.st.with ?? {};
  const why = [];
  if (!Number.isInteger(major)) why.push('no version comment');
  if ('cache' in w) why.push('cache input');
  if (!(major < 5) && w['package-manager-cache'] !== false) why.push('v5+ without package-manager-cache: false');
  return why.length ? [`${nodeSteps[i]?.name}: ${why.join(', ')}`] : [];
});
check('every setup-node step has no cache: input and is pre-v5 or sets package-manager-cache: false', nodeBad.length === 0, nodeBad.join('; '));

// Pack: the workflow checkout must be gone before `pnpm pack` runs.
const packAction = fs.readFileSync(path.join(repoRoot, '.github/actions/npm-pack/action.yml'), 'utf8');
const packRun = YAML.parse(packAction).runs.steps.map((st) => st.run ?? '').join('\n');
const rmAt = packRun.search(/rm -rf "\$GITHUB_WORKSPACE\/\.pipelines"/);
const nodeAt = packRun.search(/node "\$script_dir\/pack-packages\.mjs"/);
check('npm-pack removes the .pipelines checkout, then runs a copy of its script', rmAt >= 0 && nodeAt > rmAt && /cp "\$ACTION_PATH\/pack-packages\.mjs"/.test(packRun));
// Tag collection: the workflow checkout must be gone before the CLI runs.
const collectAction = fs.readFileSync(path.join(repoRoot, '.github/actions/tag-and-release/action.yml'), 'utf8');
const collectRun = YAML.parse(collectAction).runs.steps.map((st) => st.run ?? '').join('\n');
const rmAt2 = collectRun.search(/rm -rf "\$GITHUB_WORKSPACE\/\.pipelines"/);
const nodeAt2 = collectRun.search(/node "\$script_dir\/collect-tags\.mjs"/);
check('tag-and-release removes the .pipelines checkout, then runs a copy of collect-tags before the CLI can see the workspace', rmAt2 >= 0 && nodeAt2 > rmAt2 && /cp "\$ACTION_PATH\/collect-tags\.mjs"/.test(collectRun));
const buildSteps = jobs.build?.steps ?? [];
const pk = buildSteps.findIndex((st) => stepUses(st)?.endsWith('/npm-pack'));
check('build runs npm-pack after the install', pk > buildSteps.findIndex((st) => /pnpm install/.test(st.run ?? '')) && pk >= 0);

// Finalize: the cli check runs before changesets/action, on every run.
const fin = jobs.finalize?.steps ?? [];
const cli = fin.findIndex((st) => stepUses(st)?.endsWith('/check-changesets-cli'));
const act = fin.findIndex((st) => stepUses(st) === 'changesets/action');
check('finalize detects @changesets/cli before changesets/action, on the 2.x arm only (the detector runs the installed CLI)', cli >= 0 && act > cli && norm(fin[cli]?.if) === "needs.version.outputs.cli_major == '2'", norm(fin[cli]?.if));
// Ordered publishes: the lock is on the publish job only.
const conc = jobs.publish?.concurrency;
check('publish concurrency: group per repository and ref', conc?.group === 'npm-publish-${{ github.repository }}-${{ github.ref }}', json(conc));
check('publish concurrency: cancel-in-progress false and queue max', conc?.['cancel-in-progress'] === false && conc?.queue === 'max', json(conc));
const concElsewhere = ['build', 'finalize', 'snapshot'].filter((n) => 'concurrency' in (jobs[n] ?? {}));
check('no concurrency on build, finalize or snapshot', concElsewhere.length === 0, concElsewhere.join(' '));
// The version job is serialized in its own group: sharing the publish group
// would park it behind a publish approval.
const vconc = jobs.version?.concurrency;
check('version concurrency: own group per repository and ref', vconc?.group === 'npm-release-version-${{ github.repository }}-${{ github.ref }}', json(vconc));
check('version concurrency: cancel-in-progress false and queue max', vconc?.['cancel-in-progress'] === false && vconc?.queue === 'max', json(vconc));
check('no workflow-level concurrency', !('concurrency' in wf), json(wf.concurrency));

// Latest Release: recorded before changesets/action, corrected after it.
const isScript = (st, needle) => stepUses(st) === 'actions/github-script' && String(st.with?.script ?? '').includes(needle);
const rec = fin.findIndex((st) => isScript(st, 'recordLatest'));
const fix = fin.findIndex((st) => isScript(st, 'correctLatest'));
check('finalize records Latest before changesets/action', rec >= 0 && rec < act, `record at ${rec}, changesets/action at ${act}`);
check('finalize corrects Latest once, after changesets/action', fix > act && fin.filter((st) => isScript(st, 'correctLatest')).length === 1, `correct at ${fix}, changesets/action at ${act}`);
check('finalize passes the recorded Latest to the correction through env, not the script text', !/steps\./.test(String(fin[fix]?.with?.script ?? '')) && /previous-latest\.outputs\.previous-id/.test(fin[fix]?.env?.PREVIOUS_LATEST_ID ?? ''));
check('both Latest github-script steps retry transient API errors', fin[rec]?.with?.retries === 3 && fin[fix]?.with?.retries === 3, json([fin[rec]?.with?.retries, fin[fix]?.with?.retries]));
check('the Latest record step is unconditional', !('if' in fin[rec]));
const tagColl = fin.findIndex((st) => stepUses(st)?.endsWith('/tag-and-release'));
const ct = jobs['collect-tags']?.steps ?? [];
const ctInst = ct.findIndex((st) => /^pnpm install/.test(norm(st.run ?? '')));
const ctDet = ct.findIndex((st) => stepUses(st)?.endsWith('/check-changesets-cli'));
const ctColl = ct.findIndex((st) => stepUses(st)?.endsWith('/tag-and-release'));
const ctUp = ct.findIndex((st) => stepUses(st) === 'actions/upload-artifact');
const tagRel = fin.findIndex((st) => isScript(st, 'tagAndRelease'));
const mint = fin.findIndex((st) => stepUses(st) === 'actions/create-github-app-token');
check('the Latest correction runs when changesets/action reports a new tag (published) or the 3.x tag-and-release step created a Release', fin[fix]?.if === "steps.changesets.outputs.published == 'true' || steps.tag-and-release.outputs.releases-created == 'true'" && fin[act]?.id === 'changesets' && fin[tagRel]?.id === 'tag-and-release', json(fin[fix]?.if));
check('finalize has exactly one changesets/action step, pinned to v1.9.0 and only on major 2', fin.filter((st) => stepUses(st) === 'changesets/action').length === 1 && fin[act]?.uses === 'changesets/action@a45c4d594aa4e2c509dc14a9f2b3b67ba3780d0d' && norm(fin[act]?.if) === "needs.version.outputs.cli_major == '2'", json([fin[act]?.uses, fin[act]?.if]));
// finalize picks its arm from the version job's output (data), never from a
// step that runs the repository's CLI. On major 3 no step may install, run
// pnpm or changeset, or run the detector: those steps are all guarded to 2.
const armGuard = "needs.version.outputs.cli_major == '2'";
const codeSteps = fin.filter((st) => /pnpm (install|exec)|changeset(?!s)/.test(String(st.run ?? '')) || stepUses(st)?.endsWith('/check-changesets-cli') || stepUses(st) === 'changesets/action');
check('finalize: every step that installs, runs pnpm or changeset, or detects the CLI runs only on the 2.x arm', codeSteps.length === 3 && codeSteps.every((st) => norm(st.if) === armGuard), json(codeSteps.map((st) => [st.name ?? st.uses ?? st.run, st.if])));
check('finalize: arm conditions read needs.version.outputs.cli_major and no step output of the detector', !/steps\.cli\./.test(json(fin)) && !/steps\.cli\./.test(norm(jobs.finalize?.if)));
const majorCheck = fin.findIndex((st) => stepUses(st)?.endsWith('/check-cli-major'));
const finInstall = fin.findIndex((st) => /^pnpm install/.test(norm(st.run ?? '')));
const finGuard = fin.findIndex((st) => stepUses(st)?.endsWith('/release-guard'));
check('finalize: a plain-node action rejects any major but 2 or 3 after the guard and before the install, unconditionally, fed only the version job output', majorCheck > finGuard && majorCheck >= 0 && majorCheck < finInstall && stepUses(fin[majorCheck]) === './.pipelines-guard/.github/actions/check-cli-major' && !('if' in fin[majorCheck]) && !('run' in fin[majorCheck]) && json(fin[majorCheck].with) === json({ major: '${{ needs.version.outputs.cli_major }}' }), String(majorCheck));
check('finalize: no inline shell case for the major remains in the workflow', !/case "\$CLI_MAJOR"/.test(fs.readFileSync(relPath, 'utf8')) && !fin.some((st) => /CLI_MAJOR/.test(json(st.env ?? {}))));
const finPnpm = fin.findIndex((st) => stepUses(st) === 'pnpm/action-setup');
check('finalize: pnpm/action-setup runs only on the 2.x arm and setup-node stays unconditional', finPnpm >= 0 && norm(fin[finPnpm]?.if) === "needs.version.outputs.cli_major == '2'" && fin.filter((st) => stepUses(st) === 'actions/setup-node').every((st) => !('if' in st)) && fin.some((st) => stepUses(st) === 'actions/setup-node'), norm(fin[finPnpm]?.if));
check('version job exposes cli_major from the detector', norm(jobs.version?.outputs?.cli_major) === '${{ steps.cli.outputs.major }}', norm(jobs.version?.outputs?.cli_major));
check('collect-tags permissions are exactly contents: read', json(jobs['collect-tags']?.permissions) === json({ contents: 'read' }), json(jobs['collect-tags']?.permissions));
// The one env the job carries is the git identity on the tag step (below);
// everything else stays env-free, so no credential or setting can ride in.
const identityEnv = {
  GIT_AUTHOR_NAME: 'github-actions[bot]',
  GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
  GIT_COMMITTER_NAME: 'github-actions[bot]',
  GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com'
};
check('collect-tags has no app token, no secret, no id-token, and no env except the git identity on the tag step', !/create-github-app-token|secrets\.|id-token|app-token/.test(json(jobs['collect-tags'])) && !('env' in (jobs['collect-tags'] ?? {})) && ct.every((st, i) => i === ctColl || !('env' in st)), json(ct.map((st) => st.env)));
check('collect-tags gives the tag step, and only that step, a git committer and author identity (`changeset git-tag` makes annotated tags, which git refuses without one)', json(Object.entries(ct[ctColl]?.env ?? {}).sort()) === json(Object.entries(identityEnv).sort()) && (json(wf).match(/GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL)/g) ?? []).length === 4 && !('env' in wf) && !/user\.(name|email)/.test(json(wf)), json(ct[ctColl]?.env));
check('collect-tags installs frozen with --ignore-scripts, then runs the detector, then the collect step, then uploads one artifact', ctInst >= 0 && norm(ct[ctInst]?.run) === 'pnpm install --frozen-lockfile --ignore-scripts' && ctDet > ctInst && ctColl > ctDet && ctUp > ctColl && norm(ct[ctColl]?.if) === "steps.cli.outputs.major == '3'" && ct[ctColl]?.id === 'tag-collect' && ct.filter((st) => stepUses(st) === 'actions/upload-artifact').length === 1 && /tag-collect\.outputs\.tags-file/.test(ct[ctUp]?.with?.path ?? ''), json([ctInst, ctDet, ctColl, ctUp]));
const ctMajor = ct.map((st, i) => ({ st, i })).filter(({ st }) => stepUses(st)?.endsWith('/check-cli-major'));
check('collect-tags has exactly one unconditional check-cli-major step, after the detector and before the tag step, comparing the detector major with the version job output', ctMajor.length === 1 && !('if' in ctMajor[0].st) && ct[ctDet]?.id === 'cli' && ctMajor[0].i > ctDet && ctMajor[0].i < ctColl && ct[ctColl]?.id === 'tag-collect' && json(ctMajor[0].st.with) === json({ major: '${{ steps.cli.outputs.major }}', expected: '${{ needs.version.outputs.cli_major }}' }), json(ctMajor.map(({ i, st }) => [i, st.if, st.with])));
const ctSparse = String(ct.find((st) => stepUses(st) === 'actions/checkout' && st.with?.path === '.pipelines')?.with?.['sparse-checkout'] ?? '').split('\n').map((l) => l.trim());
check('collect-tags: the .pipelines sparse checkout lists check-cli-major', ctSparse.includes('.github/actions/check-cli-major'), json(ctSparse));
check('collect-tags runs no changeset command of its own', !ct.some((st) => /changeset/.test(st.run ?? '')));
const finalCollect = fin.filter((st) => stepUses(st)?.endsWith('/tag-and-release')).length;
check('finalize runs no collect step and no changeset git-tag call', finalCollect === 0 && !/git-tag/.test(json(fin)) && !fin.some((st) => /changeset (git-)?tag/.test(String(st.run ?? ''))), json(fin.filter((st) => /git-tag/.test(json(st))).length));
const tagDl3 = fin.findIndex((st) => stepUses(st) === 'actions/download-artifact' && st.with?.name === 'release-tags');
const tagVal = fin.findIndex((st) => /validate-tags\.mjs/.test(String(st.run ?? '')));
check('finalize downloads the tags artifact, then validates it with plain node, both before the app token is minted and only on major 3', tagDl3 > rec && tagVal > tagDl3 && mint > tagVal && norm(fin[tagDl3]?.if) === "needs.version.outputs.cli_major == '3'" && norm(fin[tagVal]?.if) === "needs.version.outputs.cli_major == '3'" && /^node \.\/\.pipelines\/\.github\/actions\/tag-and-release\/validate-tags\.mjs$/.test(norm(fin[tagVal]?.run)) && !/secrets\.|app-token/.test(json([fin[tagDl3], fin[tagVal]])), `download ${tagDl3} validate ${tagVal} mint ${mint}`);
// After the app token exists, the 3.x arm runs nothing from the repository:
// no run step, no pnpm exec, no changeset call. Steps of the frozen 2.x arm
// (changesets/action runs `changeset tag`) are exempt by their major-2 guard.
const after3 = fin.slice(mint + 1).filter((st) => !/needs\.version\.outputs\.cli_major == '2'/.test(String(st.if ?? '')));
check('finalize (3.x arm) runs no run step, pnpm exec or changeset call after the app token is minted', after3.length > 0 && after3.every((st) => !('run' in st) && !/pnpm exec|changeset(?!s)|node_modules/.test(json(st))), json(after3.filter((st) => 'run' in st || /pnpm exec|changeset(?!s)|node_modules/.test(json(st))).map((st) => st.name ?? st.uses)));
check('the tag-and-release step runs only on major 3, after the token mint and before the tag check and the Latest correction, with its inputs through env', tagRel > mint && tagRel > act && norm(fin[tagRel]?.if) === "needs.version.outputs.cli_major == '3'" && fin[tagRel]?.with?.['github-token'] === '${{ steps.app-token.outputs.token }}' && fin[tagRel]?.with?.retries === 3 && !/\$\{\{/.test(String(fin[tagRel]?.with?.script ?? '')) && fin[tagRel]?.env?.TAGS_FILE === '${{ runner.temp }}/release-tags/tags.json', json(fin[tagRel]));
const tagCheck = fin.findIndex((st) => stepUses(st)?.endsWith('/check-release-tags'));
check('finalize checks release tags after both tagging arms and before the Latest correction', tagCheck > act && tagCheck > tagRel && tagCheck < fix, `check-release-tags at ${tagCheck}, correction at ${fix}`);
const checkAction = fs.readFileSync(path.join(repoRoot, '.github/actions/check-release-tags/action.yml'), 'utf8');
const checkRun = String(YAML.parse(checkAction).runs?.steps?.[0]?.run ?? '');
check('the tag check receives what changesets/action reported (2.x publishedPackages) as an input, through env and never in script text', fin[tagCheck]?.with?.['published-packages'] === '${{ steps.changesets.outputs.publishedPackages }}' && YAML.parse(checkAction).runs?.steps?.[0]?.env?.PUBLISHED_PACKAGES === '${{ inputs.published-packages }}' && !/\$\{\{/.test(checkRun), json(fin[tagCheck]?.with));
check('the tag check receives the detected major and the validated tags file as inputs, with no expression in a script', fin[tagCheck]?.with?.major === '${{ needs.version.outputs.cli_major }}' && /release-tags\/tags\.json/.test(String(fin[tagCheck]?.with?.['tags-file'] ?? '')) && /needs\.version\.outputs\.cli_major == '3'/.test(String(fin[tagCheck]?.with?.['tags-file'] ?? '')), json(fin[tagCheck]?.with));
// The end-state check runs on every run; only the artifact download depends
// on the publish job (the artifact exists only when publish ran).
const tagDl = fin.map((st, i) => ({ st, i })).filter(({ st, i }) => stepUses(st) === 'actions/download-artifact' && i < tagCheck).pop();
const condOnPublish = fin.filter((st) => /needs\.publish\.result/.test(String(st.if ?? '')) && stepUses(st) !== undefined && !/correct/.test(String(st.if ?? '')));
check('end-state check is unconditional and follows both arms', tagCheck > act && tagCheck > tagRel && !('if' in (fin[tagCheck] ?? { if: 1 })) && tagDl !== undefined && norm(tagDl.st.if) === "needs.publish.result == 'success'" && condOnPublish.length === 1 && condOnPublish[0] === tagDl.st && fin[tagCheck]?.with?.token === '${{ github.token }}' && !/app-token/.test(json(fin[tagCheck])), json([fin[tagCheck], tagDl?.st.if]));
check('the Latest correction is the last finalize step', fix === fin.length - 1, `correction at ${fix} of ${fin.length}`);
// The checkout the correction loads its script from is unconditional (a
// release with nothing public skips publish, and the correction still runs)
// and must carry both actions' files.
const shared = fin.map((st, i) => ({ st, i })).filter(({ st, i }) => stepUses(st) === 'actions/checkout' && st.with?.path === '.pipelines' && i > act && i < fix).pop();
const sparse = String(shared?.st.with?.['sparse-checkout'] ?? '').split('\n').map((l) => l.trim());
check('finalize: the .pipelines checkout before the correction has no if and lists check-release-tags, workspace-patterns (its evaluator), correct-latest-release and tag-and-release, before the tag-and-release step', shared !== undefined && !('if' in shared.st) && sparse.includes('.github/actions/check-release-tags') && sparse.includes('.github/actions/workspace-patterns') && sparse.includes('.github/actions/correct-latest-release') && sparse.includes('.github/actions/tag-and-release') && shared.i < tagRel, json(shared?.st));
// Exact ordered allowlists for finalize and collect-tags, in the form the
// version job has: a step is identified by its action or its run text, and by
// its `if:`. A step that is not on the list (a new local action, a run step, a
// third-party action) fails, wherever it sits.
const sigOf = (st) => (typeof st.run === 'string' ? `run:${norm(st.run)}` : stepUses(st));
const sigIf = (st) => `${sigOf(st)} if:${norm(st.if ?? '')}`;
const finWant = [
  'actions/checkout if:',
  './.pipelines-guard/.github/actions/release-guard if:',
  './.pipelines-guard/.github/actions/check-cli-major if:',
  'actions/checkout if:',
  "pnpm/action-setup if:needs.version.outputs.cli_major == '2'",
  'actions/setup-node if:',
  "run:pnpm install --frozen-lockfile --ignore-scripts if:needs.version.outputs.cli_major == '2'",
  'actions/checkout if:',
  "./.pipelines/.github/actions/check-changesets-cli if:needs.version.outputs.cli_major == '2'",
  'actions/github-script if:',
  "actions/download-artifact if:needs.version.outputs.cli_major == '3'",
  "run:node ./.pipelines/.github/actions/tag-and-release/validate-tags.mjs if:needs.version.outputs.cli_major == '3'",
  'run:rm -rf .pipelines if:',
  'actions/create-github-app-token if:',
  "changesets/action if:needs.version.outputs.cli_major == '2'",
  "actions/download-artifact if:needs.publish.result == 'success'",
  'actions/checkout if:',
  "actions/github-script if:needs.version.outputs.cli_major == '3'",
  './.pipelines/.github/actions/check-release-tags if:',
  "actions/github-script if:steps.changesets.outputs.published == 'true' || steps.tag-and-release.outputs.releases-created == 'true'"
];
const finHave = fin.map(sigIf);
check('finalize steps are exactly the allowlist, with their conditions, in order', json(finHave) === json(finWant), json(finHave));
// After the token exists, the 3.x arm may run only these: artifact download,
// the checkout of this workflow's own commit, the two github-script steps that
// load files from this workflow's checkout, and the dependency-free check.
const postMint3 = fin.slice(mint + 1).filter((st) => norm(st.if) !== "needs.version.outputs.cli_major == '2'");
const postOk = (st) => !('run' in st) && (['actions/download-artifact', 'actions/checkout', 'actions/github-script'].includes(stepUses(st)) || stepUses(st) === './.pipelines/.github/actions/check-release-tags');
check('finalize (3.x arm): after the app token is minted, no run step and no local action other than check-release-tags', postMint3.length > 0 && postMint3.every(postOk), json(postMint3.filter((st) => !postOk(st)).map(sigIf)));
const requires = (st) => [...String(st.with?.script ?? '').matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]);
const finScripts = fin.filter((st) => stepUses(st) === 'actions/github-script').map(requires);
check('finalize github-script steps require exactly the two pipelines scripts, in order', json(finScripts) === json([['./.pipelines/.github/actions/correct-latest-release/correct-latest-release.cjs'], ['./.pipelines/.github/actions/tag-and-release/tag-and-release.cjs'], ['./.pipelines/.github/actions/correct-latest-release/correct-latest-release.cjs']]), json(finScripts));
const ctWant = [
  'actions/checkout if:',
  './.pipelines-guard/.github/actions/release-guard if:',
  'actions/checkout if:',
  'pnpm/action-setup if:',
  'actions/setup-node if:',
  'run:pnpm install --frozen-lockfile --ignore-scripts if:',
  'actions/checkout if:',
  './.pipelines/.github/actions/check-changesets-cli if:',
  './.pipelines/.github/actions/check-cli-major if:',
  "./.pipelines/.github/actions/tag-and-release if:steps.cli.outputs.major == '3'",
  "actions/upload-artifact if:steps.cli.outputs.major == '3'"
];
const ctHave = ct.map(sigIf);
check('collect-tags steps are exactly the allowlist, with their conditions, in order', json(ctHave) === json(ctWant), json(ctHave));
// The checkout of the caller's repository must see existing tags (so the CLI
// skips them on a private caller) and must not persist the job token.
const ctRepo = ct.filter((st) => stepUses(st) === 'actions/checkout' && !('repository' in (st.with ?? {})));
check('collect-tags: the one repository checkout fetches all tags (depth 0, no filter, no sparse checkout) and does not persist credentials', ctRepo.length === 1 && ctRepo[0].with['fetch-tags'] === true && ctRepo[0].with['persist-credentials'] === false && ctRepo[0].with['fetch-depth'] === 0 && !('filter' in ctRepo[0].with) && !('sparse-checkout' in ctRepo[0].with), json(ctRepo.map((st) => st.with)));
// The detector and validate-tags import ../workspace-patterns, so every sparse
// checkout that brings the detector must bring the shared module too. The one
// before validate-tags lists the detector, so it is covered; the checkout that
// only runs tag-and-release.cjs loads neither.
const sparseLists = Object.entries(jobs).flatMap(([name, j]) => (j.steps ?? []).filter((st) => stepUses(st) === 'actions/checkout' && 'sparse-checkout' in (st.with ?? {})).map((st) => [name, String(st.with['sparse-checkout']).split('\n').map((l) => l.trim()).filter(Boolean)]));
const needsShared = sparseLists.filter(([, l]) => l.includes('.github/actions/check-changesets-cli'));
check('every sparse checkout that lists check-changesets-cli also lists workspace-patterns', needsShared.length === 3 && needsShared.every(([, l]) => l.includes('.github/actions/workspace-patterns')), json(needsShared));
check('finalize permissions stay contents: write only', json(jobs.finalize?.permissions) === json({ contents: 'write' }), json(jobs.finalize?.permissions));

const art = Object.values(jobs.build?.steps ?? []).find((st) => stepUses(st) === 'actions/upload-artifact');
check('artifact retention is 7 days', art?.with?.['retention-days'] === 7, String(art?.with?.['retention-days']));
// Version hook: opt-in input, confined to the version job, after the guard,
// with the job's permissions unchanged and no id-token.
const vin = wf.on?.workflow_call?.inputs?.version_script;
check('version_script input exists, boolean, default false, not required', isMap(vin) && vin.type === 'boolean' && vin.default === false && vin.required === false, json(vin));
const hookJobs = Object.entries(jobs).filter(([, j]) => /ci:version|check-version-script/.test(json(j))).map(([n]) => n).join(' ');
check('ci:version and check-version-script appear only in the version job', hookJobs === 'version', hookJobs);
const vsteps = jobs.version?.steps ?? [];
const vguard = vsteps.findIndex((st) => stepUses(st)?.endsWith('/release-guard'));
const vcheck = vsteps.findIndex((st) => stepUses(st)?.endsWith('/check-version-script'));
const vact = vsteps.findIndex((st) => stepUses(st) === 'changesets/action');
const vact3 = vsteps.findIndex((st, i) => i > vact && stepUses(st) === 'changesets/action');
check('version job: hook check comes after release-guard and before changesets/action', vguard >= 0 && vcheck > vguard && vact > vcheck, 'guard ' + vguard + ' check ' + vcheck + ' action ' + vact);
check('version job: hook check runs only when version_script is true', norm(vsteps[vcheck]?.if) === 'inputs.version_script' && vsteps[vcheck]?.with?.enabled === 'true', norm(vsteps[vcheck]?.if));
const vhook = norm(vsteps[vact]?.with?.version);
// The version job's steps are an allowlist, in order, so a step that reaches
// the hook script by any spelling (quoting, a variable, a script indirection)
// is a step that is not on the list. A `run` step is identified by its text.
const vsig = (st) => (typeof st.run === 'string' ? `run:${norm(st.run)}` : stepUses(st));
const vwant = [
  'actions/checkout',
  './.pipelines-guard/.github/actions/release-guard',
  'actions/checkout',
  'pnpm/action-setup',
  'actions/setup-node',
  'actions/checkout',
  './.pipelines/.github/actions/check-workspace-protocol',
  './.pipelines/.github/actions/check-version-script',
  'run:rm -rf .pipelines .pipelines-guard',
  'run:pnpm install --frozen-lockfile --ignore-scripts',
  'actions/checkout',
  './.pipelines/.github/actions/check-changesets-cli',
  './.pipelines/.github/actions/check-cli-major',
  './.pipelines/.github/actions/check-release-head',
  'run:rm -rf .pipelines',
  'actions/create-github-app-token',
  'changesets/action',
  'changesets/action'
];
const vhave = vsteps.map(vsig);
check('version steps are exactly the allowlist, in order', json(vhave) === json(vwant), json(vhave));
// A superseded run must not write the release PR or mint the token to do it.
const vhead = vsteps.findIndex((st) => stepUses(st)?.endsWith('/check-release-head'));
const vtoken = vsteps.findIndex((st) => stepUses(st) === 'actions/create-github-app-token');
const notSuperseded = "steps.head.outputs.superseded != 'true'";
const vchk = vsteps.findIndex((st) => stepUses(st)?.endsWith('/check-cli-major'));
const vpair = vsteps.findIndex((st, i) => i > vhead && norm(st.run ?? '') === 'rm -rf .pipelines');
check('version job: the head check runs after the install and CLI checks, and only the checkout removal sits between it and the token mint', vhead > vchk && vchk >= 0 && vpair === vhead + 1 && vtoken === vpair + 1, `cli-major ${vchk} head ${vhead} rm ${vpair} token ${vtoken}`);
check('version job: the head check is given the job token, not an app secret', vsteps[vhead]?.with?.token === '${{ github.token }}' && json(vsteps[vhead]?.with) === json({ token: '${{ github.token }}' }), json(vsteps[vhead]?.with));
check('version job: head check has id head and runs unconditionally', vsteps[vhead]?.id === 'head' && !('if' in (vsteps[vhead] ?? {})));
check('version job: token minting and both changesets/action arms are skipped in a superseded run', norm(vsteps[vtoken]?.if) === notSuperseded && norm(vsteps[vact]?.if) === `steps.cli.outputs.major == '2' && ${notSuperseded}` && norm(vsteps[vact3]?.if) === `steps.cli.outputs.major == '3' && ${notSuperseded}`, json([vsteps[vtoken]?.if, vsteps[vact]?.if, vsteps[vact3]?.if]));
// The allowlist does not look at a step's shell, env or with values, or at
// job-level defaults, so the literal hook is also counted over the parsed
// jobs (comments and the input's description are not occurrences).
const hookCount = (json(jobs).match(/ci:version/g) ?? []).length;
check('ci:version appears exactly twice in the jobs, once as the conditional version input of each version job changesets step', hookCount === 2 && /ci:version/.test(String(vsteps[vact]?.with?.version)) && /ci:version/.test(String(vsteps[vact3]?.with?.['version-script'])), 'occurrences ' + hookCount);
// The version job detects the @changesets/cli major after the install, before
// the token is minted and before any changesets step, on every run, and the
// extra checkout is removed again before changesets/action.
const vdet = vsteps.findIndex((st) => stepUses(st)?.endsWith('/check-changesets-cli'));
const vinst = vsteps.findIndex((st) => /^pnpm install/.test(norm(st.run ?? '')));
const vtok = vsteps.findIndex((st) => stepUses(st) === 'actions/create-github-app-token');
const vrm = vsteps.findIndex((st, i) => i > vdet && norm(st.run ?? '') === 'rm -rf .pipelines');
check('version job: @changesets/cli major is detected after the install, before the token and changesets/action, unconditionally', vdet > vinst && vinst >= 0 && vtok > vdet && vact > vdet && !('if' in vsteps[vdet]) && vsteps[vdet]?.id === 'cli', `install ${vinst} detect ${vdet} token ${vtok} action ${vact}`);
const vmaj = vsteps.findIndex((st) => stepUses(st)?.endsWith('/check-cli-major'));
check('version job: the detector output is checked to be 2 or 3 by a plain step after the detector and before the token mint, unconditionally', vmaj > vdet && vdet >= 0 && vmaj < vtok && !('if' in vsteps[vmaj]) && json(vsteps[vmaj]?.with) === json({ major: '${{ steps.cli.outputs.major }}' }), `detect ${vdet} check ${vmaj} token ${vtok}`);
check('version job: the pipelines checkout is removed between the detector and changesets/action', vdet >= 0 && vrm > vdet && vrm < vact, `detect ${vdet} rm ${vrm} action ${vact}`);
check('finalize: the @changesets/cli detector step has id cli', fin[cli]?.id === 'cli', String(fin[cli]?.id));
check('version job has no job-level defaults', !('defaults' in (jobs.version ?? {})), json(jobs.version?.defaults));
check('version job: changesets/action version is pnpm run ci:version only under version_script', vhook === "${{ inputs.version_script && 'pnpm run ci:version' || '' }}", vhook);
const vact_keys = Object.keys(vsteps[vact]?.with ?? {}).sort().join(' ');
check('version job: changesets/action inputs are only title commit commitMode version publish', vact_keys === 'commit commitMode publish title version', vact_keys);
const V1_SHA = 'a45c4d594aa4e2c509dc14a9f2b3b67ba3780d0d';
const vacts = vsteps.filter((st) => stepUses(st) === 'changesets/action');
check('version job: exactly two changesets/action steps, the 2.x arm first', vacts.length === 2 && vact >= 0 && vact3 > vact, json(vacts.map((st) => st.uses)));
check('version job: the 2.x step is pinned to v1.9.0, runs only on major 2 and keeps id changesets', vsteps[vact]?.uses === `changesets/action@${V1_SHA}` && norm(vsteps[vact]?.if) === `steps.cli.outputs.major == '2' && ${notSuperseded}` && vsteps[vact]?.id === 'changesets', json([vsteps[vact]?.uses, vsteps[vact]?.if, vsteps[vact]?.id]));
check('version job: the 3.x step is a v2 pin, runs only on major 3 and has id changesets3', /^changesets\/action@[0-9a-f]{40}$/.test(String(vsteps[vact3]?.uses)) && vsteps[vact3]?.uses !== vsteps[vact]?.uses && norm(vsteps[vact3]?.if) === `steps.cli.outputs.major == '3' && ${notSuperseded}` && vsteps[vact3]?.id === 'changesets3', json([vsteps[vact3]?.uses, vsteps[vact3]?.if, vsteps[vact3]?.id]));
check('version job: 3.x version step has no env', isMap(vsteps[vact3]) && !('env' in vsteps[vact3]), json(vsteps[vact3]?.env));
const v3_keys = Object.keys(vsteps[vact3]?.with ?? {}).sort().join(' ');
check('version job: 3.x version step inputs are exactly the seven expected', v3_keys === 'commit-message create-github-releases github-token pr-title publish-script push-git-tags version-script', v3_keys);
check('version job: 3.x version step turns tags and Releases off and has no commitMode', vsteps[vact3]?.with?.['create-github-releases'] === false && vsteps[vact3]?.with?.['push-git-tags'] === false && !json(vsteps[vact3]).includes('commitMode'), json(vsteps[vact3]?.with));
const vh3 = norm(vsteps[vact3]?.with?.['version-script']);
check('version job: 3.x version-script is pnpm run ci:version only under version_script', vh3 === "${{ inputs.version_script && 'pnpm run ci:version' || '' }}", vh3);
check('version job: the has_changesets output reads both arms', norm(wf.jobs?.version?.outputs?.has_changesets) === "${{ steps.changesets.outputs.hasChangesets || steps.changesets3.outputs['has-changesets'] }}", norm(wf.jobs?.version?.outputs?.has_changesets));
check('version job: no id-token permission', isMap(jobs.version?.permissions) && !('id-token' in jobs.version.permissions));
check('version job: permissions are exactly contents: write and pull-requests: write', json(jobs.version?.permissions) === json({ contents: 'write', 'pull-requests': 'write' }), json(jobs.version?.permissions));
// pnpm loads a repository's .pnpmfile.cjs, which is repository code. The 2.x
// arm is frozen: its package listing is `pnpm ls -r --depth -1 --json` with the
// ignore option (held for `ls` on pnpm 9, 10 and 11), and it is reached only on
// the 2.x path (no tags artifact). The 3.x path and the shared evaluator spawn
// no package manager at all.
const strip = (t) => t.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const crt = strip(fs.readFileSync(path.join(repoRoot, '.github/actions/check-release-tags/check-release-tags.mjs'), 'utf8'));
const wsp = strip(fs.readFileSync(path.join(repoRoot, '.github/actions/workspace-patterns/workspace-patterns.mjs'), 'utf8'));
const crtPnpm = [...crt.matchAll(/['"`]pnpm['"`]\s*,\s*\[([^\]]*)\]/g)].map((m) => m[1].replace(/\s+/g, ' ').trim());
const wanted = "'ls', '-r', '--depth', '-1', '--json', '--config.ignore-pnpmfile=true'";
check('check-release-tags: every pnpm invocation is `ls -r --depth -1 --json --config.ignore-pnpmfile=true`, and there is exactly one', crtPnpm.length === 1 && crtPnpm[0] === wanted && (crt.match(/['"`]pnpm['"`]/g) ?? []).length === 1 && !/\bpnpm\s+(exec|run|install|dlx)\b/.test(crt), json(crtPnpm));
const callSites = [...crt.matchAll(/workspacePackages\(/g)].map((m) => m.index);
const armStart = crt.indexOf('if (artifact === undefined) {');
const armEnd = crt.indexOf('} else {', armStart);
check('check-release-tags: workspacePackages is called only on the 2.x path (artifact === undefined)', callSites.length === 2 && armStart > 0 && callSites.filter((i) => i > armStart && i < armEnd).length === 1 && callSites.some((i) => crt.slice(Math.max(0, i - 30), i).includes('function ')), json(callSites));
check('workspace-patterns spawns nothing: no child_process import, no spawn/exec, no pnpm', !/child_process|\bspawn(Sync)?\b|\bexecFile(Sync)?\b|\bexecSync\b|['"`]pnpm['"`]/.test(wsp), '');
// Trigger permissions: the top level is empty and the calling job's own block is the
// effective grant. It must cover, scope by scope (write >= read), the highest level
// any job of the release workflow declares.
{
  const trig = YAML.parse(fs.readFileSync(trigPath, 'utf8'));
  check('trigger top-level permissions is an empty mapping', isMap(trig.permissions) && Object.keys(trig.permissions).length === 0);
  const rank = (v) => ({ write: 2, read: 1 })[v] ?? 0;
  const relName = path.basename(relPath);
  const caller = Object.values(trig.jobs ?? {}).find((j) => typeof j.uses === 'string' && j.uses.split('@')[0].endsWith(`/${relName}`));
  const need = {};
  for (const j of Object.values(jobs)) {
    if (!isMap(j.permissions)) continue;
    for (const [scope, level] of Object.entries(j.permissions)) {
      if (rank(level) > rank(need[scope])) need[scope] = level;
    }
  }
  const effective = caller ? (isMap(caller.permissions) ? caller.permissions : isMap(trig.permissions) ? trig.permissions : {}) : {};
  const short = Object.entries(need)
    .filter(([scope, level]) => rank(effective[scope]) < rank(level))
    .map(([scope, level]) => `${scope}:${level}(has ${effective[scope] ?? 'none'})`);
  check('trigger calling job permissions cover every job scope', Boolean(caller) && short.length === 0, caller ? `short: ${short.join(' ')}` : `no job calls ${relName}`);
}
const pnpmBad = [];
let pnpmCalls = 0;
{
  const text = fs.readFileSync(path.join(repoRoot, '.github/actions/check-changesets-cli/check-changesets-cli.mjs'), 'utf8');
  for (const m of text.matchAll(/'pnpm',\s*\[([^\]]*)\]/g)) {
    pnpmCalls += 1;
    if (!m[1].includes("'--config.ignore-pnpmfile=true'")) pnpmBad.push(m[1].trim());
  }
}
check('every pnpm call in the 2.x-arm detector passes --config.ignore-pnpmfile=true (best effort: the option does not hold for exec on pnpm 11, and the caller CLI runs there anyway)', pnpmCalls >= 2 && pnpmBad.length === 0, json(pnpmBad));
console.log(out.join('\n'));
NODE
  if [ $? -ne 0 ]; then
    fail "parsed checks ran: $(head -3 "$WORK/parsed.out" | tr '\n' ';')"
  else
    while IFS= read -r line; do
      case "$line" in PASS:*) pass "${line#PASS: }" ;; FAIL:*) fail "${line#FAIL: }" ;; esac
    done <"$WORK/parsed.out"
  fi
fi

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
