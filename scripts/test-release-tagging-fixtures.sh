#!/usr/bin/env bash
# Runs the release tagging scripts against the real @changesets/cli 2.30.0 and
# 3.0.3 in scratch workspaces, so the assumptions the unit tests stub out
# (what `changeset tag` / `changeset git-tag` create, what the config reader
# returns for `ignore`, how the detector reacts to `privatePackages`) are
# checked against the actual CLIs.
#
# 3.x path: detector -> collect-tags.mjs -> validate-tags.mjs -> a stand-in for
# the push step -> check-release-tags. 2.x path: detector -> `changeset tag` ->
# the action's `publishedPackages` derived from its stdout -> a stand-in for
# the action's API tag creation -> check-release-tags. The GitHub REST calls the
# end-state check makes are answered from a local bare repository acting as
# `origin`, so nothing here reaches GitHub.
#
# Git runs as it does on a runner: no global or system config, `user.useConfigOnly`
# in every repository, and no author or committer identity in the environment of
# the CLI runs. The one identity a CLI run gets is the one the workflow gives the
# 3.x tag step, read from the workflow file itself (RELEASE_WORKFLOW overrides
# the path, to falsify the workflow against a scratch copy). The identity the
# fixtures use to build their own repositories never reaches a CLI run.
#
# Network: only the two `pnpm add` installs may reach the registry. Every other
# command runs with an unreachable registry, empty user/global npmrc files and
# no npm token in the environment. No publish-capable subcommand is ever run.
#
# Usage: bash scripts/test-release-tagging-fixtures.sh
# Requires: bash, git, jq, node, pnpm, and registry access for the install step.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ACTIONS="$REPO_ROOT/.github/actions"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Credential isolation: empty npmrc files, no token variables.
: >"$WORK/npmrc-user"
: >"$WORK/npmrc-global"
unset NODE_AUTH_TOKEN NPM_TOKEN
export NPM_CONFIG_USERCONFIG="$WORK/npmrc-user" NPM_CONFIG_GLOBALCONFIG="$WORK/npmrc-global"
# Git: no user/system config (no signing, no hooks from the host). The fixtures'
# own commits and tags take the identity below; `noid` removes it for CLI runs.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.invalid
noid() { env -u GIT_AUTHOR_NAME -u GIT_AUTHOR_EMAIL -u GIT_COMMITTER_NAME -u GIT_COMMITTER_EMAIL "$@"; }

PASS=0
FAIL=0

pass() {
  PASS=$((PASS + 1))
  echo "PASS: $1"
}
fail() {
  FAIL=$((FAIL + 1))
  echo "FAIL: $1"
  [ -n "${2:-}" ] && printf '%s\n' "$2" | sed 's/^/      /'
}

# expect_rc LABEL WANTED_RC -- uses $RC and $OUT from the last `run`.
expect_rc() {
  if [ "$RC" -eq "$2" ]; then pass "$1"; else fail "$1 (exit $RC, wanted $2)" "$OUT"; fi
}
# expect_out LABEL FIXED_STRING -- $OUT must contain the string.
expect_out() {
  if printf '%s' "$OUT" | grep -qF -- "$2"; then pass "$1"; else fail "$1 (output lacks: $2)" "$OUT"; fi
}
expect_eq() {
  if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 (got '$2', wanted '$3')"; fi
}

# run DIR CMD... -- runs in DIR, captures combined output in $OUT and status in $RC.
run() {
  local dir="$1"
  shift
  OUT="$(cd "$dir" && "$@" 2>&1)"
  RC=$?
}

# --- the only step that may reach the registry --------------------------------
install_cli() {
  local version="$1" dir="$WORK/cli-${1%%.*}"
  mkdir -p "$dir"
  printf '{"name":"cli-host","private":true,"version":"0.0.0"}\n' >"$dir/package.json"
  # Only the registry variables are cleared here; everything else stays isolated.
  if ! (cd "$dir" && env -u npm_config_registry -u NPM_CONFIG_REGISTRY \
    pnpm add --save-exact --ignore-scripts "@changesets/cli@$version" >"$dir/install.log" 2>&1); then
    echo "Could not install @changesets/cli@$version:" >&2
    cat "$dir/install.log" >&2
    exit 1
  fi
}

install_cli 2.30.0
install_cli 3.0.3
# From here on nothing may reach the registry.
export npm_config_registry=http://127.0.0.1:9

# --- the end-state check driver ----------------------------------------------
# Imports the real check and answers its GitHub REST reads from the bare
# repository named by FIXTURE_REMOTE. Only GET requests exist in the check, and
# the stub throws on anything that is not a ref, tag object or release read.
cat >"$WORK/check-driver.mjs" <<'DRIVER'
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const { main } = await import(pathToFileURL(process.env.CHECK_MODULE).href);
const remote = process.env.FIXTURE_REMOTE;
const git = (args) => spawnSync('git', ['--git-dir', remote, ...args], { encoding: 'utf8' });
const reply = (status, body) => ({ status, json: async () => body });

const fetchImpl = async (url, init) => {
  if (init?.method !== undefined && init.method !== 'GET') throw new Error(`non-GET call: ${init.method}`);
  const { pathname } = new URL(url);
  let match = /\/git\/ref\/tags\/(.+)$/.exec(pathname);
  if (match) {
    const ref = `refs/tags/${decodeURIComponent(match[1])}`;
    const sha = git(['rev-parse', '--verify', '--quiet', ref]);
    if (sha.status !== 0) return reply(404, {});
    const type = git(['cat-file', '-t', sha.stdout.trim()]).stdout.trim();
    return reply(200, { object: { type, sha: sha.stdout.trim() } });
  }
  match = /\/git\/tags\/([0-9a-f]{40})$/.exec(pathname);
  if (match) {
    const body = git(['cat-file', '-p', match[1]]).stdout;
    const target = /^object ([0-9a-f]{40})$/m.exec(body)?.[1];
    const type = /^type (\w+)$/m.exec(body)?.[1];
    return reply(200, { object: { type, sha: target } });
  }
  if (/\/releases\/tags\//.test(pathname)) return reply(404, {});
  throw new Error(`unexpected request: ${pathname}`);
};

process.exitCode = await main({
  env: {
    GITHUB_REPOSITORY: 'example/fixture',
    GITHUB_TOKEN: 'fixture-token-not-used',
    GITHUB_API_URL: 'http://fixture.invalid',
    GITHUB_WORKSPACE: process.cwd(),
    GITHUB_SHA: process.env.FIXTURE_SHA,
    CLI_MAJOR: process.env.FIXTURE_MAJOR,
    TAGS_FILE: process.env.FIXTURE_TAGS_FILE ?? '',
    PUBLISHED_PACKAGES: process.env.FIXTURE_PUBLISHED ?? '',
    TARBALL_DIRECTORY: ''
  },
  fetchImpl
});
DRIVER

# --- fixture builders ---------------------------------------------------------
CASE_N=0

# write_pkg DIR NAME VERSION PRIVATE(true|false)
write_pkg() {
  mkdir -p "$1"
  jq -n --arg n "$2" --arg v "$3" --argjson p "$4" \
    '{name: $n, version: $v, private: $p} | if .private then . else del(.private) end' >"$1/package.json"
}

# new_workspace MAJOR LAYOUT CONFIG_JSON [NAME VERSION PRIVATE]...
# LAYOUT: multi (members under packages/), prefix (members under pos-<name>,
# listed as 'pos-*') or single (one root package).
# Sets WS, REMOTE. Commits the tree, pushes `main` to a bare `origin`.
new_workspace() {
  local major="$1" layout="$2" config="$3"
  shift 3
  CASE_N=$((CASE_N + 1))
  WS="$WORK/ws-$CASE_N"
  REMOTE="$WORK/remote-$CASE_N.git"
  mkdir -p "$WS/.changeset"
  if [ "$layout" = multi ] || [ "$layout" = prefix ]; then
    printf '{"name":"fixture-root","private":true}\n' >"$WS/package.json"
    local base=packages pattern='packages/*' prefix=""
    if [ "$layout" = prefix ]; then base=. pattern='pos-*' prefix=pos-; fi
    printf "packages:\n  - '%s'\n" "$pattern" >"$WS/pnpm-workspace.yaml"
    while [ "$#" -ge 3 ]; do
      write_pkg "$WS/$base/$prefix$(basename "$1")" "$1" "$2" "$3"
      shift 3
    done
  else
    write_pkg "$WS" "$1" "$2" "$3"
  fi
  # The CLI is resolved from the repository's own node_modules, as in a release run.
  jq --arg v "$(jq -r .version "$WORK/cli-$major/node_modules/@changesets/cli/package.json")" \
    '.devDependencies = {"@changesets/cli": $v}' "$WS/package.json" >"$WS/package.json.tmp"
  mv "$WS/package.json.tmp" "$WS/package.json"
  ln -s "$WORK/cli-$major/node_modules" "$WS/node_modules"
  printf '%s\n' "$config" >"$WS/.changeset/config.json"
  printf 'node_modules\n' >"$WS/.gitignore"
  git init -q -b main "$WS"
  # As on a runner: git never guesses an identity, it takes one from the
  # configuration or the environment or it refuses.
  git -C "$WS" config --local user.useConfigOnly true
  git init -q --bare -b main "$REMOTE"
  git -C "$WS" remote add origin "$REMOTE"
  git -C "$WS" add -A
  git -C "$WS" commit -q -m "initial"
  git -C "$WS" push -q origin main
}

# A second commit, so a tag can sit at an earlier commit than HEAD.
add_commit() {
  printf '%s\n' "$1" >"$WS/note.txt"
  git -C "$WS" add note.txt
  git -C "$WS" commit -q -m "$1"
}

head_sha() { git -C "$WS" rev-parse HEAD; }

config_json() {
  # config_json IGNORE_JSON PRIVATE_PACKAGES_JSON(or "")
  local ignore="$1" priv="$2"
  jq -n --argjson ignore "$ignore" --arg priv "$priv" \
    '{changelog: false, commit: false, access: "public", baseBranch: "main", ignore: $ignore}
     | if $priv == "" then . else . + {privatePackages: ($priv | fromjson)} end'
}

DETECTOR="$ACTIONS/check-changesets-cli/check-changesets-cli.mjs"
COLLECT="$ACTIONS/tag-and-release/collect-tags.mjs"
VALIDATE="$ACTIONS/tag-and-release/validate-tags.mjs"

detect() { run "$WS" node "$DETECTOR"; }

# The environment the workflow gives the 3.x tag step, as KEY=VALUE lines, read
# from the workflow file so the fixtures follow it. Empty when the step has none.
WORKFLOW="${RELEASE_WORKFLOW:-$REPO_ROOT/.github/workflows/apps-npm-release.yml}"
WF_ENV="$(node - "$REPO_ROOT/node_modules/yaml" "$WORKFLOW" <<'NODE'
const [yamlDir, file] = process.argv.slice(2);
const YAML = require(yamlDir);
const fs = require('node:fs');
const wf = YAML.parse(fs.readFileSync(file, 'utf8'));
const step = (wf.jobs['collect-tags']?.steps ?? []).find((st) => String(st.uses ?? '').includes('/tag-and-release@') || String(st.uses ?? '').endsWith('/tag-and-release'));
for (const [key, value] of Object.entries(step?.env ?? {})) console.log(`${key}=${value}`);
NODE
)"
# with_workflow_env CMD...: runs CMD with exactly that environment and no other identity.
with_workflow_env() {
  local line args=()
  while IFS= read -r line; do [ -n "$line" ] && args+=("$line"); done <<<"$WF_ENV"
  if [ "${#args[@]}" -eq 0 ]; then noid "$@"; else noid env "${args[@]}" "$@"; fi
}
if [ -n "$WF_ENV" ]; then pass "the workflow's tag step sets an environment ($(printf '%s\n' "$WF_ENV" | wc -l | tr -d ' ') values)"; else fail "the workflow's tag step sets no environment"; fi

# collect3: collect-tags.mjs (under the workflow's env, otherwise no identity)
# then validate-tags.mjs. Leaves collect's result in C_RC/C_OUT, and validate's
# in $RC/$OUT.
collect3() {
  TAGS_FILE="$WORK/tags-$CASE_N.json"
  export TAGS_FILE
  run "$WS" with_workflow_env node "$COLLECT"
  C_RC=$RC C_OUT=$OUT
  if [ "$C_RC" -eq 0 ]; then
    GITHUB_WORKSPACE="$WS" GITHUB_SHA="$(head_sha)" run "$WS" node "$VALIDATE"
  fi
}

# push_created TAGS...: stands in for the step that pushes the validated tags.
push_tags() {
  local tag
  for tag in "$@"; do git -C "$WS" push -q origin "refs/tags/$tag"; done
}

# check MAJOR: the end-state check against the local bare remote.
check() {
  FIXTURE_REMOTE="$REMOTE" FIXTURE_SHA="$(head_sha)" FIXTURE_MAJOR="$1" FIXTURE_PUBLISHED="${PUBLISHED:-}" \
    FIXTURE_TAGS_FILE="${2:-}" CHECK_MODULE="${CHECK_RELEASE_TAGS:-$ACTIONS/check-release-tags/check-release-tags.mjs}" \
    run "$WS" node "$WORK/check-driver.mjs"
}

tag_names() { jq -r '[.tags[].tag] | sort | join(",")' "$TAGS_FILE"; }
expected_names() { jq -r '[.expected[].tag] | sort | join(",")' "$TAGS_FILE"; }
local_tags() { git -C "$WS" tag --points-at HEAD | sort | paste -sd, -; }
remote_tags() { git --git-dir "$REMOTE" tag | sort | paste -sd, -; }

PRIV_ON='{"version":true,"tag":true}'

# =============================================================================
echo "== @changesets/cli 3.0.3 =="
# =============================================================================

echo "-- 3.x: public + private"
new_workspace 3 multi "$(config_json '[]' "$PRIV_ON")" \
  @fx/pub 1.0.0 false @fx/priv 1.0.0 true
detect
expect_rc "3.x pub+priv: detector accepts" 0
expect_out "3.x pub+priv: detector reports major 3" "@changesets/cli 3.0.3"
collect3
expect_rc "3.x pub+priv: tags artifact validates" 0
expect_eq "3.x pub+priv: created tags" "$(tag_names)" "@fx/priv@1.0.0,@fx/pub@1.0.0"
expect_eq "3.x pub+priv: expected tags" "$(expected_names)" "@fx/priv@1.0.0,@fx/pub@1.0.0"
expect_eq "3.x pub+priv: tags exist locally at HEAD" "$(local_tags)" "@fx/priv@1.0.0,@fx/pub@1.0.0"
push_tags @fx/pub@1.0.0 @fx/priv@1.0.0
check 3 "$TAGS_FILE"
expect_rc "3.x pub+priv: end-state check passes" 0
# Re-run: the tags are now at HEAD, so nothing is created but all are expected.
collect3
expect_rc "3.x re-run: tags artifact validates" 0
expect_eq "3.x re-run: creates no tag" "$(tag_names)" ""
expect_eq "3.x re-run: expected tags unchanged" "$(expected_names)" "@fx/priv@1.0.0,@fx/pub@1.0.0"
check 3 "$TAGS_FILE"
expect_rc "3.x re-run: end-state check passes" 0

echo "-- 3.x: git identity (a runner has none)"
new_workspace 3 multi "$(config_json '[]' "$PRIV_ON")" @fx/pub 1.0.0 false @fx/priv 1.0.0 true
TAGS_FILE="$WORK/tags-noenv-$CASE_N.json"
export TAGS_FILE
run "$WS" noid node "$COLLECT"
IDENT_RC=$RC IDENT_OUT=$OUT
expect_eq "3.x without an identity: collect-tags fails" "$IDENT_RC" "1"
expect_eq "3.x without an identity: it names every tag the CLI reported and none created" "$IDENT_OUT" "::error title=Tagging failed::The tags \"changeset git-tag\" reported differ from the tags created at HEAD. Reported only: [@fx/priv@1.0.0, @fx/pub@1.0.0]. Created only: []."
expect_eq "3.x without an identity: git created no local tag" "$(local_tags)" ""
expect_eq "3.x without an identity: no tags file is left for the artifact step" "$(test -e "$TAGS_FILE" && echo present || echo absent)" "absent"
collect3
expect_rc "3.x with the workflow's env: collect-tags exits 0" 0
expect_eq "3.x with the workflow's env: the CLI created both tags" "$(tag_names)" "@fx/priv@1.0.0,@fx/pub@1.0.0"
expect_eq "3.x with the workflow's env: the tags exist locally at HEAD" "$(local_tags)" "@fx/priv@1.0.0,@fx/pub@1.0.0"
expect_eq "3.x with the workflow's env: the tags are annotated" "$(git -C "$WS" for-each-ref --format='%(objecttype)' refs/tags | sort -u)" "tag"
expect_eq "3.x with the workflow's env: the tagger is the workflow's identity" "$(git -C "$WS" for-each-ref --format='%(taggername) %(taggeremail)' refs/tags | sort -u)" "github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>"

echo "-- 3.x: prefix-* layout"
new_workspace 3 prefix "$(config_json '[]' "$PRIV_ON")" \
  @fx/pub 1.0.0 false @fx/priv 1.0.0 true
detect
expect_rc "3.x prefix-*: detector accepts the layout" 0
collect3
expect_rc "3.x prefix-*: tags artifact validates entries under pos-*" 0
expect_eq "3.x prefix-*: created tags" "$(tag_names)" "@fx/priv@1.0.0,@fx/pub@1.0.0"
push_tags @fx/pub@1.0.0 @fx/priv@1.0.0
check 3 "$TAGS_FILE"
expect_rc "3.x prefix-*: end-state check passes" 0

echo "-- 3.x: a pattern the evaluator cannot match exactly as pnpm does is refused before publish"
for bad in "a/**/b" "a/{x,y}" "a/?" "a/[xy]"; do
  new_workspace 3 multi "$(config_json '[]' "$PRIV_ON")" @fx/pub 1.0.0 false
  printf "packages:\n  - '%s'\n" "$bad" >"$WS/pnpm-workspace.yaml"
  detect
  expect_rc "3.x unsupported pattern $bad: detector fails" 1
  expect_out "3.x unsupported pattern $bad: names the pattern" "cannot be evaluated"
done

echo "-- 3.x: private only"
new_workspace 3 multi "$(config_json '[]' "$PRIV_ON")" @fx/priv 2.0.0 true
detect
expect_rc "3.x private-only: detector accepts" 0
collect3
expect_rc "3.x private-only: tags artifact validates" 0
expect_eq "3.x private-only: created tags" "$(tag_names)" "@fx/priv@2.0.0"
push_tags @fx/priv@2.0.0
check 3 "$TAGS_FILE"
expect_rc "3.x private-only: end-state check passes" 0

echo "-- 3.x: private package, tag disabled"
new_workspace 3 multi "$(config_json '[]' '{"version":true,"tag":false}')" \
  @fx/pub 1.0.0 false @fx/priv 1.0.0 true
detect
expect_rc "3.x tag:false: detector accepts an explicit setting" 0
collect3
expect_eq "3.x tag:false: only the public package is tagged" "$(tag_names)" "@fx/pub@1.0.0"
expect_eq "3.x tag:false: only the public package is expected" "$(expected_names)" "@fx/pub@1.0.0"

echo "-- 3.x: single-package repository"
new_workspace 3 single "$(config_json '[]' '')" solo 1.2.3 false
detect
expect_rc "3.x single: detector accepts" 0
collect3
expect_rc "3.x single: tags artifact validates" 0
expect_eq "3.x single: created tag is v<version>" "$(tag_names)" "v1.2.3"
expect_eq "3.x single: expected tag is v<version>" "$(expected_names)" "v1.2.3"
push_tags v1.2.3
check 3 "$TAGS_FILE"
expect_rc "3.x single: end-state check passes" 0

echo "-- 3.x: ignore with an exact name"
new_workspace 3 multi "$(config_json '["@fx/skip"]' "$PRIV_ON")" \
  @fx/keep 1.0.0 false @fx/skip 1.0.0 false
detect
expect_rc "3.x ignore exact: detector accepts" 0
collect3
expect_rc "3.x ignore exact: tags artifact validates" 0
expect_eq "3.x ignore exact: created tags" "$(tag_names)" "@fx/keep@1.0.0"
expect_eq "3.x ignore exact: expected tags" "$(expected_names)" "@fx/keep@1.0.0"
push_tags @fx/keep@1.0.0
check 3 "$TAGS_FILE"
expect_rc "3.x ignore exact: end-state check passes" 0

echo "-- 3.x: ignore with a scope glob"
new_workspace 3 multi "$(config_json '["@fx/*"]' "$PRIV_ON")" \
  @fx/one 1.0.0 false @fx/two 1.0.0 false plain 1.0.0 false
detect
expect_rc "3.x ignore glob: detector accepts" 0
collect3
expect_rc "3.x ignore glob: tags artifact validates" 0
expect_eq "3.x ignore glob: created tags" "$(tag_names)" "plain@1.0.0"
expect_eq "3.x ignore glob: expected tags" "$(expected_names)" "plain@1.0.0"

echo "-- 3.x: ignore with ! negation"
new_workspace 3 multi "$(config_json '["@fx/*","!@fx/one"]' "$PRIV_ON")" \
  @fx/one 1.0.0 false @fx/two 1.0.0 false plain 1.0.0 false
detect
expect_rc "3.x ignore negation: detector accepts" 0
collect3
expect_rc "3.x ignore negation: tags artifact validates" 0
expect_eq "3.x ignore negation: created tags" "$(tag_names)" "@fx/one@1.0.0,plain@1.0.0"
expect_eq "3.x ignore negation: expected tags" "$(expected_names)" "@fx/one@1.0.0,plain@1.0.0"

echo "-- 3.x: privatePackages absent with a private package"
new_workspace 3 multi "$(config_json '[]' '')" @fx/pub 1.0.0 false @fx/priv 1.0.0 true
detect
expect_rc "3.x absent privatePackages: detector fails" 1
expect_out "3.x absent privatePackages: message names the setting" '"privatePackages"'

echo "-- 3.x: privatePackages absent, no private package"
new_workspace 3 multi "$(config_json '[]' '')" @fx/pub 1.0.0 false
detect
expect_rc "3.x absent privatePackages, all public: detector accepts" 0

echo "-- 3.x: tag already on the remote at another commit"
new_workspace 3 multi "$(config_json '[]' "$PRIV_ON")" @fx/pub 1.0.0 false
git -C "$WS" tag -a "@fx/pub@1.0.0" -m old
git -C "$WS" push -q origin "refs/tags/@fx/pub@1.0.0"
git -C "$WS" tag -d "@fx/pub@1.0.0" >/dev/null
add_commit "second"
# The CLI sees the remote tag and creates nothing; the package keeps its earlier tag.
collect3
expect_rc "3.x earlier tag: tags artifact validates" 0
expect_eq "3.x earlier tag: the CLI creates no tag" "$(tag_names)" ""
expect_eq "3.x earlier tag: the tag is still expected" "$(expected_names)" "@fx/pub@1.0.0"
check 3 "$TAGS_FILE"
expect_rc "3.x earlier tag: end-state check passes (expected tags may sit at any commit)" 0
# A tag the run created, that appears on the remote at another commit before the
# check, is reported: created tags must point at the run's commit.
new_workspace 3 multi "$(config_json '[]' "$PRIV_ON")" @fx/pub 1.0.0 false
add_commit "second"
collect3
expect_eq "3.x conflict: the CLI creates the tag" "$(tag_names)" "@fx/pub@1.0.0"
git -C "$WS" push -q origin "$(git -C "$WS" rev-parse HEAD~1):refs/tags/@fx/pub@1.0.0"
check 3 "$TAGS_FILE"
expect_rc "3.x conflict: end-state check fails" 1
expect_out "3.x conflict: names the conflicting tag" "@fx/pub@1.0.0 (points at another commit)"
expect_eq "3.x conflict: the remote tag is untouched" "$(git --git-dir "$REMOTE" rev-parse '@fx/pub@1.0.0^{commit}')" "$(git -C "$WS" rev-parse HEAD~1)"

echo "-- 3.x: private caller, clone made by the pinned checkout's own fetch, origin then unreachable"
# A private caller has no git credential once the checkout step is over, so the
# CLI's remote tag lookup fails and reads as "no such tag". The clone is made
# with the exact fetch arguments actions/checkout@34e11487 (v4.3.1) runs, read
# from src/git-source-provider.ts and src/git-command-manager.ts at that SHA:
#   fetch-depth 0, fetch-tags true, no filter, no sparse checkout:
#     git -c protocol.version=2 fetch --prune --no-recurse-submodules origin \
#       +refs/heads/*:refs/remotes/origin/* +refs/tags/*:refs/tags/*
#   fetch-depth 1, fetch-tags true (the old setting; no --no-tags, one refspec):
#     git -c protocol.version=2 fetch --prune --no-recurse-submodules --depth=1 \
#       origin +<sha>:refs/remotes/origin/main
# The fetch is made over a file:// URL so --depth is honoured as it is over HTTPS.
# Then origin is made unreachable (GIT_TERMINAL_PROMPT=0 is already exported).

# seed_old_tag: a remote holding an old tag on an unchanged package and a later
# commit that bumps another one. Sets REMOTE and SEED_WS.
seed_old_tag() {
  new_workspace 3 multi "$(config_json '[]' "$PRIV_ON")" @fx/old 1.0.0 false @fx/new 1.0.0 false
  git -C "$WS" tag -a "@fx/old@1.0.0" -m old
  git -C "$WS" push -q origin "refs/tags/@fx/old@1.0.0"
  add_commit "second"
  printf '%s\n' '{"name":"@fx/new","version":"2.0.0"}' >"$WS/packages/new/package.json"
  git -C "$WS" add -A
  git -C "$WS" commit -q -m "bump new"
  git -C "$WS" push -q origin main
  SEED_WS="$WS"
}

# action_clone DEPTH: replaces WS with a fresh clone of REMOTE made the way the
# pinned checkout makes it, with origin unreachable afterwards.
action_clone() {
  local depth="$1" sha cl="$WORK/clone-$CASE_N-$1"
  sha="$(git -C "$SEED_WS" rev-parse HEAD)"
  git init -q -b main "$cl"
  git -C "$cl" config --local user.useConfigOnly true
  git -C "$cl" remote add origin "file://$REMOTE"
  if [ "$depth" = 0 ]; then
    git -C "$cl" -c protocol.version=2 fetch --prune --no-recurse-submodules origin \
      '+refs/heads/*:refs/remotes/origin/*' '+refs/tags/*:refs/tags/*'
  else
    git -C "$cl" -c protocol.version=2 fetch --prune --no-recurse-submodules --depth="$depth" origin \
      "+$sha:refs/remotes/origin/main"
  fi
  git -C "$cl" checkout -q --force -B main "$sha"
  ln -s "$WORK/cli-3/node_modules" "$cl/node_modules"
  git -C "$cl" remote set-url origin https://127.0.0.1:9/fixture.git
  WS="$cl"
}

seed_old_tag
action_clone 0
expect_eq "3.x private caller, depth 0: the old tag is in the clone" "$(git -C "$WS" tag | sort | paste -sd, -)" "@fx/old@1.0.0"
collect3
expect_rc "3.x private caller, depth 0: tags artifact validates" 0
expect_eq "3.x private caller, depth 0: only the bumped package is tagged" "$(tag_names)" "@fx/new@2.0.0"
expect_eq "3.x private caller, depth 0: both tags are expected" "$(expected_names)" "@fx/new@2.0.0,@fx/old@1.0.0"
git -C "$WS" remote set-url origin "file://$REMOTE"
push_tags @fx/new@2.0.0
check 3 "$TAGS_FILE"
expect_rc "3.x private caller, depth 0: end-state check passes" 0

echo "-- 3.x: private caller, depth 1 (the old setting): the old tag is absent, so the run must not end green"
seed_old_tag
action_clone 1
expect_eq "3.x private caller, depth 1: the old tag is NOT in the clone" "$(git -C "$WS" tag | sort | paste -sd, -)" ""
collect3
expect_eq "3.x private caller, depth 1: the CLI creates both tags" "$(tag_names)" "@fx/new@2.0.0,@fx/old@1.0.0"
git -C "$WS" remote set-url origin "file://$REMOTE"
push_tags @fx/new@2.0.0
check 3 "$TAGS_FILE"
expect_rc "3.x private caller, depth 1: the run does not end green" 1
expect_out "3.x private caller, depth 1: names the conflict" "@fx/old@1.0.0 (points at another commit)"

echo "-- 3.x: an artifact entry that disagrees with the checkout"
new_workspace 3 multi "$(config_json '[]' "$PRIV_ON")" @fx/pub 1.0.0 false
collect3
jq '.tags[0].tag = "@fx/pub@9.9.9"' "$TAGS_FILE" >"$TAGS_FILE.bad"
TAGS_FILE="$TAGS_FILE.bad" GITHUB_WORKSPACE="$WS" GITHUB_SHA="$(head_sha)" run "$WS" node "$VALIDATE"
expect_rc "3.x forged tag: validation fails closed" 1
expect_out "3.x forged tag: names the problem" "not the package.json name and version"

# =============================================================================
echo "== @changesets/cli 2.30.0 =="
# =============================================================================

# changesets/action@a45c4d594aa4e2c509dc14a9f2b3b67ba3780d0d (v1.9.0), which the
# 2.x finalize step runs with `publish: pnpm exec changeset tag` and
# `commitMode: github-api`, builds its `publishedPackages` output in
# src/run.ts `runPublish` from the script's stdout, whatever git did:
#   multi-package repository (tool !== "root"): every line matching
#     /New tag:\s+(@[^/]+\/[^@]+|[^/]+)@([^\s]+)/ names a package (its name is
#     looked up among the workspace packages, an unknown name throws) and the
#     output carries that package's `name` and the `version` in its package.json;
#   single-package repository (tool "root"): any line matching /New tag:/ adds
#     the root package once.
# In github-api mode it then creates each tag on the remote with
# git.createRef({ ref: refs/tags/<tag>, sha: GITHUB_SHA }) (src/git.ts `pushTag`),
# which needs no local tag. The helper below reproduces that derivation.
cat >"$WORK/derive-published.mjs" <<'DERIVE'
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [stdoutFile, repo, layout] = process.argv.slice(2);
const stdout = readFileSync(stdoutFile, 'utf8');
const readPkg = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const members = (layout === 'single' ? [] : readdirSync(repo, { recursive: true, withFileTypes: true }))
  .filter((e) => e.isFile() && e.name === 'package.json')
  .map((e) => join(e.parentPath, e.name))
  .filter((f) => !f.includes('node_modules') && f !== join(repo, 'package.json'))
  .map((f) => readPkg(join(f, '..')));
const released = [];
if (layout === 'single') {
  const root = readPkg(repo);
  if (stdout.split('\n').some((line) => /New tag:/.test(line))) released.push(root);
} else {
  const byName = new Map(members.map((p) => [p.name, p]));
  for (const line of stdout.split('\n')) {
    const match = line.match(/New tag:\s+(@[^/]+\/[^@]+|[^/]+)@([^\s]+)/);
    if (match === null) continue;
    const pkg = byName.get(match[1]);
    if (pkg === undefined) throw new Error(`Package "${match[1]}" not found.`);
    released.push(pkg);
  }
}
console.log(JSON.stringify(released.map((p) => ({ name: p.name, version: p.version }))));
DERIVE

# tag2 [LAYOUT]: the real `changeset tag` with no git identity (the 2.x finalize
# step gives none), then the action's `publishedPackages` from its stdout.
# Leaves $PUBLISHED and the CLI's result in $RC/$OUT.
tag2() {
  run "$WS" noid pnpm exec changeset tag
  printf '%s\n' "$OUT" >"$WORK/tag2-$CASE_N.out"
  PUBLISHED="$(cd "$WS" && node "$WORK/derive-published.mjs" "$WORK/tag2-$CASE_N.out" "$WS" "${1:-multi}" 2>&1)"
}

# create_remote_tags TAGS...: the action's `createRef` for each reported tag, at
# the run's commit, with no local tag.
create_remote_tags() {
  local tag
  for tag in "$@"; do git -C "$WS" push -q origin "$(head_sha):refs/tags/$tag"; done
}

echo "-- 2.x: public + private, git without an identity"
new_workspace 2 multi "$(config_json '[]' "$PRIV_ON")" \
  @fx/pub 1.0.0 false @fx/priv 1.0.0 true
detect
expect_rc "2.x pub+priv: detector accepts" 0
expect_out "2.x pub+priv: detector reports major 2" "@changesets/cli 2.30.0"
tag2
expect_rc "2.x pub+priv: changeset tag exits 0 although git cannot create its tags" 0
expect_eq "2.x pub+priv: changeset tag still prints a New tag line per package" "$(printf '%s\n' "$OUT" | grep -c 'New tag:')" "2"
expect_eq "2.x pub+priv: git created no tag, so none is local" "$(local_tags)" ""
expect_eq "2.x pub+priv: the action reports every tag, private included" "$(printf '%s' "$PUBLISHED" | jq -c 'sort_by(.name)')" '[{"name":"@fx/priv","version":"1.0.0"},{"name":"@fx/pub","version":"1.0.0"}]'
check 2
expect_rc "2.x pub+priv: end-state check fails while the remote has no tag" 1
create_remote_tags @fx/pub@1.0.0
check 2
expect_rc "2.x pub+priv: end-state check fails while one reported tag is missing" 1
expect_out "2.x pub+priv: names the missing tag" "@fx/priv@1.0.0"
create_remote_tags @fx/priv@1.0.0
expect_eq "2.x pub+priv: still no local tag" "$(local_tags)" ""
check 2
expect_rc "2.x pub+priv: end-state check passes with the tags on the remote at the run commit" 0
expect_out "2.x pub+priv: counts both created tags" "2 created tag(s)"

echo "-- 2.x: prefix-* layout"
new_workspace 2 prefix "$(config_json '[]' "$PRIV_ON")" \
  @fx/pub 1.0.0 false @fx/priv 1.0.0 true
detect
expect_rc "2.x prefix-*: detector accepts" 0
tag2
expect_rc "2.x prefix-*: changeset tag succeeds" 0
check 2
expect_rc "2.x prefix-*: end-state check fails before the tags exist" 1
create_remote_tags @fx/pub@1.0.0 @fx/priv@1.0.0
check 2
expect_rc "2.x prefix-*: end-state check passes after the tags exist" 0

echo "-- 2.x: private only"
new_workspace 2 multi "$(config_json '[]' "$PRIV_ON")" @fx/priv 2.0.0 true
detect
expect_rc "2.x private-only: detector accepts" 0
tag2
expect_rc "2.x private-only: changeset tag succeeds" 0
expect_eq "2.x private-only: no local tag" "$(local_tags)" ""
expect_eq "2.x private-only: the action reports the private tag" "$PUBLISHED" '[{"name":"@fx/priv","version":"2.0.0"}]'
check 2
expect_rc "2.x private-only: end-state check fails with no tag on the remote" 1
expect_out "2.x private-only: names the missing tag" "@fx/priv@2.0.0"
create_remote_tags @fx/priv@2.0.0
check 2
expect_rc "2.x private-only: end-state check passes with the tag on the remote" 0

echo "-- 2.x: private only, the tag sits at another commit"
new_workspace 2 multi "$(config_json '[]' "$PRIV_ON")" @fx/priv 2.0.0 true
add_commit "second"
tag2
git -C "$WS" push -q origin "$(git -C "$WS" rev-parse HEAD~1):refs/tags/@fx/priv@2.0.0"
check 2
expect_rc "2.x private-only: a reported tag at another commit fails" 1
expect_out "2.x private-only: names the conflicting tag" "@fx/priv@2.0.0 (points at another commit)"

echo "-- 2.x: single-package repository"
new_workspace 2 single "$(config_json '[]' '')" solo 1.2.3 false
detect
expect_rc "2.x single: detector accepts" 0
tag2 single
expect_rc "2.x single: changeset tag succeeds" 0
expect_eq "2.x single: the action reports the root package" "$PUBLISHED" '[{"name":"solo","version":"1.2.3"}]'
check 2
expect_rc "2.x single: end-state check fails before the tag exists" 1
create_remote_tags v1.2.3
check 2
expect_rc "2.x single: end-state check passes with the v<version> tag on the remote" 0

echo "-- 2.x: privatePackages absent with a private package"
new_workspace 2 multi "$(config_json '[]' '')" @fx/pub 1.0.0 false @fx/priv 1.0.0 true
detect
expect_rc "2.x absent privatePackages: detector accepts (2.x has no such requirement)" 0

echo "-- 2.x: tag already on the remote at another commit"
new_workspace 2 multi "$(config_json '[]' "$PRIV_ON")" @fx/pub 1.0.0 false
git -C "$WS" tag -a "@fx/pub@1.0.0" -m old
git -C "$WS" push -q origin "refs/tags/@fx/pub@1.0.0"
git -C "$WS" tag -d "@fx/pub@1.0.0" >/dev/null
add_commit "second"
tag2
expect_rc "2.x earlier tag: changeset tag succeeds" 0
expect_eq "2.x earlier tag: the CLI reports no tag" "$PUBLISHED" "[]"
check 2
expect_rc "2.x earlier tag: end-state check passes (nothing created)" 0

echo "-- 2.x: the end-state check refuses a missing or malformed list"
PUBLISHED="" check 2
expect_rc "2.x no list: fails closed" 1
expect_out "2.x no list: says so" "published packages list is missing"
PUBLISHED='[{"name":"@fx/pub","version":"1.0.0","extra":1}]' check 2
expect_rc "2.x malformed list: fails closed" 1

echo
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
