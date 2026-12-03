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

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
