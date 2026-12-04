#!/usr/bin/env bash
# Asserts the structure of the docker-test composite action so a library tag
# (a package with no Dockerfile) skips green. The action must resolve the
# package before pnpm or setup-node run, and every step after resolve must be
# gated on should_build, otherwise setup-node's pnpm cache post step fails the
# run at cleanup on a skip ("Path Validation Error").
#
# Usage: bash scripts/test-docker-test-action.sh [action-file]
# Requires: bash, node, and the repo's devDependencies installed
# (`pnpm install`), for the `yaml` parser.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ACTION="${1:-$REPO_ROOT/.github/actions/docker-test/action.yml}"
YAML_DIR="$REPO_ROOT/node_modules/yaml"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); echo "PASS: $1"; }
fail() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }

if [ ! -f "$ACTION" ]; then
  fail "action file exists ($ACTION)"
  echo "Results: $PASS passed, $FAIL failed"
  exit 1
fi
pass "action file exists"

if [ ! -f "$YAML_DIR/package.json" ]; then
  fail "yaml parser available (run pnpm install)"
  echo "Results: $PASS passed, $FAIL failed"
  exit 1
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

node - "$YAML_DIR" "$ACTION" >"$WORK/parsed.out" 2>&1 <<'NODE'
const [yamlDir, actionPath] = process.argv.slice(2);
const fs = require('node:fs');
const YAML = require(yamlDir);
const out = [];
const check = (desc, ok, detail = '') =>
  out.push(`${ok ? 'PASS' : 'FAIL'}: ${desc}${ok || !detail ? '' : ` (${detail})`}`);
const steps = YAML.parse(fs.readFileSync(actionPath, 'utf8'))?.runs?.steps ?? [];
const label = (s, i) => s.name ?? s.uses ?? `step ${i}`;
const usesName = (s) => (typeof s.uses === 'string' ? s.uses.split('@')[0] : '');
const GATE = "steps.resolve.outputs.should_build == 'true'";
const gated = (s) => typeof s.if === 'string' && s.if.replace(/\s+/g, ' ').includes(GATE);

const resolveIdx = steps.findIndex((s) => s.id === 'resolve');
check('a step with id resolve exists', resolveIdx >= 0);
const after = resolveIdx >= 0 ? steps.map((s, i) => [s, i]).filter(([, i]) => i > resolveIdx) : [];

// (1) resolve runs before any setup-node or pnpm/action-setup step.
const setupIdx = steps
  .map((s, i) => [s, i])
  .filter(([s]) => ['actions/setup-node', 'pnpm/action-setup'].includes(usesName(s)));
check('setup-node and pnpm/action-setup are present', setupIdx.length === 2, String(setupIdx.length));
const early = setupIdx.filter(([, i]) => resolveIdx < 0 || i < resolveIdx).map(([s, i]) => label(s, i));
check('resolve comes before setup-node and pnpm/action-setup', resolveIdx >= 0 && early.length === 0, early.join(', '));

// The resolve step itself must not call pnpm.
const resolveRun = resolveIdx >= 0 ? String(steps[resolveIdx].run ?? '') : '';
check('resolve step does not use pnpm', resolveIdx >= 0 && !/\bpnpm\b/.test(resolveRun.replace(/^\s*#.*$/gm, '')));

// (2) setup steps and every later step carry the should_build gate.
const setupUngated = setupIdx.filter(([s]) => !gated(s)).map(([s, i]) => label(s, i));
check('setup-node and pnpm/action-setup are gated on should_build', setupUngated.length === 0, setupUngated.join(', '));
const ungated = after.filter(([s]) => !gated(s)).map(([s, i]) => label(s, i));
check('every step after resolve is gated on should_build', ungated.length === 0, ungated.join(', '));

// (3) nothing that caches runs before resolve or without the gate.
const caches = (s) =>
  usesName(s) === 'actions/cache' ||
  (usesName(s) === 'actions/setup-node' && s.with && s.with.cache) ||
  /--cache-(from|to)\b/.test(String(s.run ?? ''));
const cacheBad = steps
  .map((s, i) => [s, i])
  .filter(([s, i]) => caches(s) && (resolveIdx < 0 || i < resolveIdx || !gated(s)))
  .map(([s, i]) => label(s, i));
check('no cache step runs before resolve or without the should_build gate', cacheBad.length === 0, cacheBad.join(', '));
check('at least one cache step exists (the check is not vacuous)', steps.some(caches));

console.log(out.join('\n'));
NODE
status=$?
if [ "$status" -ne 0 ]; then
  fail "parsed checks ran (node exit $status: $(head -3 "$WORK/parsed.out" | tr '\n' ';'))"
else
  while IFS= read -r line; do
    case "$line" in PASS:*) pass "${line#PASS: }" ;; FAIL:*) fail "${line#FAIL: }" ;; esac
  done <"$WORK/parsed.out"
fi

# Resolution fixtures: run the resolve step's own script (extracted from the
# action, so the test cannot drift from what CI executes) against throwaway
# workspaces. These pin the lookup contract: .claude and node_modules copies
# are invisible, one real match resolves, several real matches fail loudly.
node - "$YAML_DIR" "$ACTION" >"$WORK/resolve.sh" 2>"$WORK/resolve-extract.err" <<'NODE'
const [yamlDir, actionPath] = process.argv.slice(2);
const YAML = require(yamlDir);
const steps = YAML.parse(require('node:fs').readFileSync(actionPath, 'utf8'))?.runs?.steps ?? [];
const run = steps.find((s) => s.id === 'resolve')?.run;
if (typeof run !== 'string') process.exit(1);
process.stdout.write(run);
NODE
if [ $? -ne 0 ]; then
  fail "resolve script extracted for fixtures ($(head -3 "$WORK/resolve-extract.err" | tr '\n' ';'))"
else
  mk_pkg() { mkdir -p "$1" && printf '{"name":"%s"}\n' "$2" >"$1/package.json"; }

  # Runs the resolve script as the composite action's `shell: bash` does
  # (-eo pipefail) with the tag in TAG_INPUT. Sets RESOLVE_STATUS,
  # RESOLVE_STDOUT and RESOLVE_OUTPUTS (the $GITHUB_OUTPUT file contents).
  # RESOLVE_PATH, when set, replaces PATH for the run.
  run_resolve() {
    local ws="$1" tag="$2"
    : >"$WORK/gh-output"
    RESOLVE_STDOUT="$(env PATH="${RESOLVE_PATH:-$PATH}" TAG_INPUT="$tag" GITHUB_WORKSPACE="$ws" \
      GITHUB_OUTPUT="$WORK/gh-output" "$BASH" -eo pipefail "$WORK/resolve.sh" 2>&1)"
    RESOLVE_STATUS=$?
    RESOLVE_OUTPUTS="$(cat "$WORK/gh-output")"
  }

  case_n=0
  new_ws() { case_n=$((case_n + 1)); WS="$WORK/fx$case_n"; mkdir -p "$WS"; }

  # (i) one match, nested, resolves to its Dockerfile.
  new_ws
  mk_pkg "$WS/pkgs/svc" svc
  : >"$WS/pkgs/svc/Dockerfile"
  run_resolve "$WS" svc@1.0.0
  if [ "$RESOLVE_STATUS" -eq 0 ] \
    && grep -qx 'dockerfile_path=pkgs/svc/Dockerfile' <<<"$RESOLVE_OUTPUTS" \
    && grep -qx 'should_build=true' <<<"$RESOLVE_OUTPUTS"; then
    pass "resolve: a single match resolves to its nested Dockerfile"
  else
    fail "resolve: a single match resolves to its nested Dockerfile (status $RESOLVE_STATUS: $RESOLVE_OUTPUTS)"
  fi

  # (ii) two matches fail, and the error names both paths.
  new_ws
  mk_pkg "$WS/pkgs/a" svc
  mk_pkg "$WS/pkgs/b" svc
  : >"$WS/pkgs/a/Dockerfile"
  : >"$WS/pkgs/b/Dockerfile"
  run_resolve "$WS" svc@1.0.0
  error_line="$(grep '^::error::' <<<"$RESOLVE_STDOUT" || true)"
  if [ "$RESOLVE_STATUS" -ne 0 ] \
    && [ "$(grep -c '^::error::' <<<"$RESOLVE_STDOUT")" -eq 1 ] \
    && grep -qF "$WS/pkgs/a/package.json" <<<"$error_line" \
    && grep -qF "$WS/pkgs/b/package.json" <<<"$error_line"; then
    pass "resolve: two matches fail with one ::error:: line naming both paths"
  else
    fail "resolve: two matches fail with one ::error:: line naming both paths (status $RESOLVE_STATUS: $RESOLVE_STDOUT)"
  fi

  # (iii) a match only under node_modules is ignored: green skip.
  new_ws
  mk_pkg "$WS/node_modules/svc" svc
  : >"$WS/node_modules/svc/Dockerfile"
  run_resolve "$WS" svc@1.0.0
  if [ "$RESOLVE_STATUS" -eq 0 ] && grep -qx 'should_build=false' <<<"$RESOLVE_OUTPUTS" \
    && ! grep -q 'should_build=true' <<<"$RESOLVE_OUTPUTS"; then
    pass "resolve: a match only under node_modules is ignored (green skip)"
  else
    fail "resolve: a match only under node_modules is ignored (status $RESOLVE_STATUS: $RESOLVE_OUTPUTS)"
  fi

  # (iv) a match only under .claude is ignored: green skip.
  new_ws
  mk_pkg "$WS/.claude/worktrees/w/pkgs/svc" svc
  : >"$WS/.claude/worktrees/w/pkgs/svc/Dockerfile"
  run_resolve "$WS" svc@1.0.0
  if [ "$RESOLVE_STATUS" -eq 0 ] && grep -qx 'should_build=false' <<<"$RESOLVE_OUTPUTS" \
    && ! grep -q 'should_build=true' <<<"$RESOLVE_OUTPUTS"; then
    pass "resolve: a match only under .claude is ignored (green skip)"
  else
    fail "resolve: a match only under .claude is ignored (status $RESOLVE_STATUS: $RESOLVE_OUTPUTS)"
  fi

  # (v) a same-name copy under .claude beside a real package resolves to the real one.
  new_ws
  mk_pkg "$WS/pkgs/svc" svc
  : >"$WS/pkgs/svc/Dockerfile"
  mk_pkg "$WS/.claude/worktrees/w/pkgs/svc" svc
  : >"$WS/.claude/worktrees/w/pkgs/svc/Dockerfile"
  run_resolve "$WS" svc@1.0.0
  if [ "$RESOLVE_STATUS" -eq 0 ] \
    && grep -qx 'dockerfile_path=pkgs/svc/Dockerfile' <<<"$RESOLVE_OUTPUTS" \
    && grep -qx 'should_build=true' <<<"$RESOLVE_OUTPUTS"; then
    pass "resolve: a .claude copy beside the real package resolves to the real one"
  else
    fail "resolve: a .claude copy beside the real package resolves to the real one (status $RESOLVE_STATUS: $RESOLVE_STDOUT $RESOLVE_OUTPUTS)"
  fi

  # (vi) a package at the workspace root. The emitted path is pinned exactly:
  # for a root package the workspace-prefix strip does not apply, so the path
  # is absolute, and docker's -f accepts that.
  new_ws
  mk_pkg "$WS" svc
  : >"$WS/Dockerfile"
  run_resolve "$WS" svc@1.0.0
  if [ "$RESOLVE_STATUS" -eq 0 ] \
    && grep -qxF "dockerfile_path=$WS/Dockerfile" <<<"$RESOLVE_OUTPUTS" \
    && grep -qx 'should_build=true' <<<"$RESOLVE_OUTPUTS"; then
    pass "resolve: a root package resolves to its Dockerfile"
  else
    fail "resolve: a root package resolves to its Dockerfile (status $RESOLVE_STATUS: $RESOLVE_STDOUT $RESOLVE_OUTPUTS)"
  fi

  # (vii) a library tag: the name matches but there is no Dockerfile. A green
  # skip with a single notice, not an error.
  new_ws
  mk_pkg "$WS/pkgs/lib" lib
  run_resolve "$WS" lib@1.0.0
  if [ "$RESOLVE_STATUS" -eq 0 ] \
    && grep -qx 'should_build=false' <<<"$RESOLVE_OUTPUTS" \
    && ! grep -q 'should_build=true' <<<"$RESOLVE_OUTPUTS" \
    && [ "$(grep -c '^::notice::' <<<"$RESOLVE_STDOUT")" -eq 1 ] \
    && ! grep -q '^::error::' <<<"$RESOLVE_STDOUT"; then
    pass "resolve: a library tag with no Dockerfile skips green with one notice"
  else
    fail "resolve: a library tag with no Dockerfile skips green with one notice (status $RESOLVE_STATUS: $RESOLVE_STDOUT $RESOLVE_OUTPUTS)"
  fi

  # (viii) the lookup itself failing (node missing from PATH) must fail the
  # step. A swallowed failure would read as "package not found" and skip a
  # deployable service's tests and release green.
  new_ws
  mk_pkg "$WS/pkgs/svc" svc
  : >"$WS/pkgs/svc/Dockerfile"
  NO_NODE_BIN="$WORK/no-node-bin"
  mkdir -p "$NO_NODE_BIN"
  for tool in find xargs sort dirname wc paste; do
    ln -sf "$(command -v "$tool")" "$NO_NODE_BIN/$tool"
  done
  RESOLVE_PATH="$NO_NODE_BIN" run_resolve "$WS" svc@1.0.0
  if [ "$RESOLVE_STATUS" -ne 0 ] && ! grep -q 'should_build=true' <<<"$RESOLVE_OUTPUTS"; then
    pass "resolve: a failing lookup fails the step instead of skipping green"
  else
    fail "resolve: a failing lookup fails the step instead of skipping green (status $RESOLVE_STATUS: $RESOLVE_STDOUT $RESOLVE_OUTPUTS)"
  fi
fi

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
