#!/usr/bin/env bash
# Asserts the release-pull-request skip condition used by the shared CI
# composite action, the changeset check and the codegen drift check.
#
# Each skips only when all three hold: the head branch is named
# changeset-release/*, the pull request head lives in the same repository as
# the base, and the pull request was opened by the release bot's app. Every
# per-step if: of the composite and the job-level if: of both workflows must
# be exactly that expression, and no other head_ref test may remain in these
# files. The expression is also evaluated as boolean logic for the cases that
# matter, so the text and the behaviour are pinned together.
#
# Usage: bash scripts/test-release-bot-skip.sh [repo-root]
# Requires: bash, node, and the repo's devDependencies installed
# (pnpm install), for the yaml parser.
set -uo pipefail

SCRIPT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO_ROOT="${1:-$SCRIPT_ROOT}"
YAML_DIR="$SCRIPT_ROOT/node_modules/yaml"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); echo "PASS: $1"; }
fail() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }

if [ ! -f "$YAML_DIR/package.json" ]; then
  fail "yaml parser available (run pnpm install)"
  echo "Results: $PASS passed, $FAIL failed"
  exit 1
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

node - "$YAML_DIR" "$REPO_ROOT" >"$WORK/parsed.out" 2>&1 <<'NODE'
const [yamlDir, root] = process.argv.slice(2);
const fs = require('node:fs');
const path = require('node:path');
const YAML = require(yamlDir);

const out = [];
const check = (desc, ok, detail = '') =>
  out.push((ok ? 'PASS' : 'FAIL') + ': ' + desc + (ok || !detail ? '' : ' (' + detail + ')'));

const BOT = '0xpolygon-changesets-release-bot[bot]';
const EXPECTED =
  "!(startsWith(github.head_ref, 'changeset-release/') && " +
  'github.event.pull_request.head.repo.full_name == github.repository && ' +
  "github.event.pull_request.user.login == '" + BOT + "')";

const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const files = {
  composite: '.github/actions/ci/action.yml',
  changeset: '.github/workflows/apps-changeset-check.yml',
  drift: '.github/workflows/apps-codegen-drift-check.yml'
};

// The condition on every step of the composite action.
const composite = YAML.parse(read(files.composite));
const steps = composite?.runs?.steps ?? [];
check('composite action has steps', steps.length > 0, String(steps.length));
steps.forEach((s, i) =>
  check(files.composite + ' steps[' + i + '] if is the release-bot condition', s.if === EXPECTED, String(s.if))
);

// The condition on the job of each workflow.
const changeset = YAML.parse(read(files.changeset));
check(
  files.changeset + ' job check if is the release-bot condition',
  changeset?.jobs?.check?.if === EXPECTED,
  String(changeset?.jobs?.check?.if)
);
const drift = YAML.parse(read(files.drift));
check(
  files.drift + ' job drift-check if is the release-bot condition',
  drift?.jobs?.['drift-check']?.if === EXPECTED,
  String(drift?.jobs?.['drift-check']?.if)
);

// No other head_ref test remains once the expected expression is removed.
for (const rel of Object.values(files)) {
  const rest = read(rel).split(EXPECTED).join('');
  check(rel + ' has no other head_ref condition', !/head_ref|head\.ref/.test(rest));
}

// Evaluate the expression as written in the files: true means the step or job runs.
const evaluate = (expr, github) => {
  if (!/^[\w\s.!&=()',/\[\]-]+$/.test(expr)) throw new Error('unexpected characters in expression');
  const js = expr.replace(/(\w)\.(?=\w)/g, '$1?.').replace(/==/g, '===');
  const startsWith = (value, prefix) =>
    typeof value === 'string' && value.toLowerCase().startsWith(String(prefix).toLowerCase());
  return new Function('github', 'startsWith', 'return (' + js + ');')(github, startsWith);
};

const REPO = 'example-org/example-repo';
const pr = ({ headRepo, login, ref }) => ({
  head_ref: ref,
  repository: REPO,
  event: { pull_request: { head: { repo: headRepo === null ? null : { full_name: headRepo } }, user: { login } } }
});
const cases = [
  ['same-repo release bot, changeset-release/ head', pr({ headRepo: REPO, login: BOT, ref: 'changeset-release/main' }), false],
  ['other-repo head with a changeset-release/ name', pr({ headRepo: 'someone/example-repo', login: 'someone', ref: 'changeset-release/main' }), true],
  ['other-repo head with a changeset-release/ name and the bot login', pr({ headRepo: 'someone/example-repo', login: BOT, ref: 'changeset-release/main' }), true],
  ['same-repo non-bot with a changeset-release/ name', pr({ headRepo: REPO, login: 'a-writer', ref: 'changeset-release/main' }), true],
  ['same-repo bot with another branch name', pr({ headRepo: REPO, login: BOT, ref: 'feature/x' }), true],
  ['normal pull request', pr({ headRepo: REPO, login: 'a-writer', ref: 'feature/x' }), true],
  ['head repository unavailable', pr({ headRepo: null, login: BOT, ref: 'changeset-release/main' }), true]
];
const conditions = [
  ...steps.map((s, i) => [files.composite + ' steps[' + i + ']', s.if]),
  [files.changeset + ' job', changeset?.jobs?.check?.if],
  [files.drift + ' job', drift?.jobs?.['drift-check']?.if]
];
for (const [where, expr] of conditions) {
  for (const [name, ctx, runs] of cases) {
    let got;
    try {
      got = evaluate(String(expr), ctx);
    } catch (e) {
      got = 'error: ' + e.message;
    }
    check(where + ': ' + name + ' -> ' + (runs ? 'runs' : 'skipped'), got === runs, String(got));
  }
}

console.log(out.join('\n'));
NODE
NODE_STATUS=$?

cat "$WORK/parsed.out"
if [ "$NODE_STATUS" -ne 0 ]; then
  fail "checker ran (node exited $NODE_STATUS)"
fi

PASS=$((PASS + $(grep -c '^PASS:' "$WORK/parsed.out")))
FAIL=$((FAIL + $(grep -c '^FAIL:' "$WORK/parsed.out")))
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
