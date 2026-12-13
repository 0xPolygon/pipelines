#!/usr/bin/env bash
# Asserts that every actions/checkout in an Apps-owned workflow or composite
# action sets `persist-credentials: false`. Without it the checkout leaves the
# job's GitHub token in the git configuration for every later step to read, and
# every consumer inherits that through the composites and the canonical trigger
# files. A step that needs git authentication is given a token of its own
# instead (claude-code-action configures its own; the dist rebuild commits
# through the API with GITHUB_TOKEN in that step's env).
#
# Scanned: every composite action under .github/actions and every
# .github/workflows/apps-*.yml. Files owned by other teams are out of scope.
# The one exception is the checkout in apps-npm-release.yml that carries
# `# zizmor: ignore[artipacked]`; it is owned and tracked separately, and it is
# matched by file and by that comment on that step's `uses:` line, so any other
# checkout without the key fails.
#
# Usage: bash scripts/test-persist-credentials.sh [repo-root]
# Requires: bash, node, and the repo's devDependencies installed
# (`pnpm install`), for the `yaml` parser.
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

if [ ! -d "$REPO_ROOT/.github" ]; then
  fail ".github exists under $REPO_ROOT"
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
  out.push(`${ok ? 'PASS' : 'FAIL'}: ${desc}${ok || !detail ? '' : ` (${detail})`}`);

const EXEMPT_FILE = 'apps-npm-release.yml';
const EXEMPT_MARKER = /zizmor: ignore\[artipacked\]/;

const compositeFiles = [];
const actionsDir = path.join(root, '.github', 'actions');
if (fs.existsSync(actionsDir)) {
  for (const d of fs.readdirSync(actionsDir).sort()) {
    const f = path.join(actionsDir, d, 'action.yml');
    if (fs.existsSync(f)) compositeFiles.push(f);
  }
}
const workflowsDir = path.join(root, '.github', 'workflows');
const workflowFiles = fs.existsSync(workflowsDir)
  ? fs
      .readdirSync(workflowsDir)
      .filter((n) => /^apps-.*\.ya?ml$/.test(n))
      .sort()
      .map((n) => path.join(workflowsDir, n))
  : [];

// Every step node of a file, with a label for the report.
const stepsOf = (file, doc) => {
  const found = [];
  const seqItems = (node) => (YAML.isSeq(node) ? node.items : []);
  const runs = doc.getIn(['runs', 'steps'], true);
  seqItems(runs).forEach((s, i) => found.push([`steps[${i}]`, s]));
  const jobs = doc.get('jobs', true);
  if (YAML.isMap(jobs)) {
    for (const job of jobs.items) {
      const jobId = String(job.key);
      seqItems(job.value?.get?.('steps', true)).forEach((s, i) =>
        found.push([`${jobId}.steps[${i}]`, s])
      );
    }
  }
  return found;
};

let checkoutCount = 0;
let exempted = 0;
for (const file of [...compositeFiles, ...workflowFiles]) {
  const rel = path.relative(root, file);
  const doc = YAML.parseDocument(fs.readFileSync(file, 'utf8'));
  for (const [label, step] of stepsOf(file, doc)) {
    if (!YAML.isMap(step)) continue;
    const usesNode = step.get('uses', true);
    const uses = usesNode?.value;
    if (typeof uses !== 'string' || !uses.startsWith('actions/checkout@')) continue;
    checkoutCount += 1;
    const persist = step.get('with', true)?.get?.('persist-credentials');
    const ok = persist === false || persist === 'false';
    if (ok) {
      check(`${rel} ${label} sets persist-credentials: false`, true);
    } else if (
      path.basename(file) === EXEMPT_FILE &&
      EXEMPT_MARKER.test(usesNode.comment ?? '')
    ) {
      exempted += 1;
      check(`${rel} ${label} is the named zizmor artipacked exception`, true);
    } else {
      check(`${rel} ${label} sets persist-credentials: false`, false, `got ${String(persist)}`);
    }
  }
}

check('composite actions were found', compositeFiles.length > 0);
check('apps-*.yml workflows were found', workflowFiles.length > 0);
check('checkouts were found', checkoutCount > 0, String(checkoutCount));
check('at most one named exception is used', exempted <= 1, String(exempted));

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
