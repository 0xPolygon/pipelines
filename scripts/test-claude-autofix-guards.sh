#!/usr/bin/env bash
# test-claude-autofix-guards.sh
#
# Structural checks for .github/workflows/ai-platform-claude-autofix.yml.
# The workflow's logic is inline shell that only runs inside Actions, so this
# test asserts the structure the controls depend on using grep and awk: which
# steps exist, the order they run in, and what each agent step is configured
# with. Comment-only lines are ignored, so a comment cannot satisfy a check.
#
# The requester checks also run: the dispatcher's shell function and both
# github-script requester scripts are extracted from the workflow and executed
# against stubbed GitHub API answers.
#
# Usage: bash scripts/test-claude-autofix-guards.sh [path/to/workflow.yml [path/to/trigger.yml]]
# Requires: bash 3.2+, grep, sed, awk, tr, jq, node

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
F="${1:-$REPO_ROOT/.github/workflows/ai-platform-claude-autofix.yml}"
T="${2:-$REPO_ROOT/.github/workflows/ai-platform-claude-autofix-trigger.yml}"

if [ ! -f "$F" ]; then
  echo "workflow file not found: $F" >&2
  exit 2
fi
if [ ! -f "$T" ]; then
  echo "trigger file not found: $T" >&2
  exit 2
fi

PASS=0
FAIL=0

pass() { echo "  ok: $1"; PASS=$((PASS + 1)); }
fail() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

# check NAME EXPECTED ACTUAL
check() {
  if [ "$2" = "$3" ]; then
    pass "$1"
  else
    fail "$1 (expected: $2, got: $3)"
  fi
}

# Non-comment lines of the workflow.
nc() { grep -vE '^[[:space:]]*#' "$F" || true; }

# Count matching lines on stdin; prints 0 (and succeeds) when none match.
cnt() {
  local n
  n=$(grep -c "$@") || true
  echo "${n:-0}"
}

# First line number of a non-comment line matching REGEX inside job JOB.
lineof() {
  awk -v job="$1" -v pat="$2" '
    /^jobs:/ { injobs = 1 }
    injobs && /^  [a-z][a-z-]*:[[:space:]]*$/ { cur = $1; sub(/:$/, "", cur) }
    cur == job && $0 !~ /^[[:space:]]*#/ && $0 ~ pat { print NR; exit }
  ' "$F"
}

# check_before NAME JOB FIRST_REGEX SECOND_REGEX: FIRST appears above SECOND in JOB.
check_before() {
  local a b
  a=$(lineof "$2" "$3")
  b=$(lineof "$2" "$4")
  if [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; then
    pass "$1"
  else
    fail "$1 (first at line '${a:-none}', second at line '${b:-none}')"
  fi
}

# One line per claude_args block: "<blocks> <blocks with exactly one
# '--setting-sources user' line> <blocks with a '--strict-mcp-config' line>".
claude_args_summary() {
  nc | awk '
    function close_block() {
      if (inb) { b++; if (ss == 1) S++; if (sm >= 1) M++; inb = 0 }
    }
    { match($0, /^ */); ind = RLENGTH }
    inb && $0 !~ /^[[:space:]]*$/ && ind <= bind { close_block() }
    /claude_args:[[:space:]]*\|/ { inb = 1; bind = ind; ss = 0; sm = 0; next }
    inb {
      t = $0
      sub(/^[[:space:]]+/, "", t); sub(/[[:space:]]+$/, "", t)
      if (t == "--setting-sources user") ss++
      if (t == "--strict-mcp-config") sm++
    }
    END { close_block(); printf "%d %d %d\n", b + 0, S + 0, M + 0 }'
}

# Every entry of every --allowedTools line, one per output line.
allow_entries() {
  nc | grep -- '--allowedTools' \
    | sed -E 's/^[[:space:]]*--allowedTools[[:space:]]+"//; s/"[[:space:]]*$//' \
    | tr ',' '\n' || true
}

# Every allowed entry must equal one of these full forms; a widened rule
# (a trailing wildcard, an extra verb) matches none of them.
EXPR='\$\{\{ [^}]+ \}\}'
REPO='\$\{\{ github\.repository \}\}'
ALLOW_RE="^(Bash\\(gh pr (view|diff|checks|comment) ${EXPR}:\\*\\)"
ALLOW_RE="${ALLOW_RE}|Bash\\(gh pr edit ${EXPR} --add-label \\\$\\{\\{ env\\.STOP_LABEL \\}\\}\\)"
ALLOW_RE="${ALLOW_RE}|Bash\\(gh api repos/${REPO}/pulls/\\\$\\{\\{ github\\.event\\.pull_request\\.number \\}\\}/(comments|reviews) --paginate\\)"
ALLOW_RE="${ALLOW_RE}|Bash\\(gh api repos/${REPO}/commits/${EXPR}/check-runs:\\*\\)"
ALLOW_RE="${ALLOW_RE}|Bash\\(gh api repos/${REPO}/check-runs/\\*\\)"
ALLOW_RE="${ALLOW_RE}|Bash\\(gh run (list|view):\\*\\)"
ALLOW_RE="${ALLOW_RE}|Bash\\(git (status|diff|diff --stat|log --oneline -n 50)\\)"
ALLOW_RE="${ALLOW_RE}|Read|Edit\\(\\./\\*\\*\\)|Grep|Glob|mcp__github_file_ops__(commit|delete)_files)\$"

echo "Checking $F"

echo "Credential handling"
check "G1 both checkouts set persist-credentials: false" 2 \
  "$(nc | cnt 'persist-credentials: false')"
check "G2 no remote URL rewritten to embed a token" 0 \
  "$(nc | cnt 'git remote set-url origin "https://x-access-token')"
check "G3 no bare git ls-remote / git fetch" 0 \
  "$(nc | cnt -E '(^|[^_[:alnum:]])git (ls-remote|fetch)( |$)')"
check "G4 git network calls go through git_auth (ls-remote, fetch, definitions)" "4 2 4" \
  "$(nc | cnt 'git_auth ls-remote') $(nc | cnt 'git_auth fetch') $(nc | cnt '^ *git_auth() {')"
# The agent action's tag-mode pin fetch runs before it installs its own
# credential. On a private repository it only works because origin points at
# the local checkout (see the step's comment), so origin must be switched
# after the last authenticated pre-run call and before the agent starts.
check "P1 origin pointed at the local checkout exactly once, with no credential" "1 0" \
  "$(nc | cnt -F 'git remote set-url origin "file://') $(nc | grep -F 'git remote set-url origin "file://' | cnt -E 'token|AUTHORIZATION|@')"
check_before "P1 review job: branch head recorded before origin points at the checkout" fix-review-feedback \
  'name: Record branch head before autofix' 'name: Serve the PR head to the agent action from the checkout'
check_before "P1 review job: origin points at the checkout before the agent step" fix-review-feedback \
  'name: Serve the PR head to the agent action from the checkout' 'claude-code-action@'
check_before "P1 review job: hard gate resets origin before its network calls" fix-review-feedback \
  'git remote set-url origin "[$][{]GITHUB_SERVER_URL[}]' 'AFTER_SHA=[$][(]git_auth ls-remote'

echo "Interpreter isolation"
check "G5 every python3 invocation uses -P (invocations, with -P)" "8 8" \
  "$(nc | grep -v -- '--disallowedTools' | cnt 'python3 ') $(nc | cnt 'python3 -P ')"

echo "Step order"
check_before "G6 review job: matcher install precedes checkout" fix-review-feedback \
  'name: Install path matcher dependency' 'uses: actions/checkout@'
check_before "G6 fixer job: matcher install precedes checkout" fix-failing-checks \
  'name: Install path matcher dependency' 'uses: actions/checkout@'
check_before "S4 review job: requester gate precedes checkout" fix-review-feedback \
  'id: authz' 'uses: actions/checkout@'
check_before "S4 fixer job: requester gate precedes checkout" fix-failing-checks \
  'id: authz' 'uses: actions/checkout@'
check_before "S4 fixer job: base-branch configuration step precedes path policy parse" fix-failing-checks \
  'name: Use agent configuration from the base branch' 'name: Parse and validate path policy'
check "G10 base-branch configuration step defined once" 1 \
  "$(nc | cnt 'name: Use agent configuration from the base branch')"

echo "Agent command list"
check "S4 workflow has two agent steps" 2 "$(nc | cnt 'claude-code-action@')"
check "G7 command list has no bare Bash entry" 0 \
  "$(allow_entries | cnt -x 'Bash')"
check "G8 command list has no interpreter or package-manager entry" 0 \
  "$(allow_entries | cnt -E 'Bash\((npm|pnpm|yarn|npx|node|python|pip|make|bash|sh|curl|wget)([^[:alnum:]]|$)')"
check "S4 every command-list entry matches a permitted form" 0 \
  "$(allow_entries | grep -cvE "$ALLOW_RE" || true)"
check "B2 no git allow entry uses a ':*' prefix" 0 \
  "$(allow_entries | cnt -E '^Bash\(git .*:\*')"
check "n7 no Write( entry in any command list" 0 \
  "$(nc | grep -- '--allowedTools' | cnt -F 'Write(')"
check "S4 six --allowedTools lines (three per agent step)" 6 \
  "$(nc | cnt -- '--allowedTools')"

echo "Agent configuration sources"
check "G9 claude_args blocks / with '--setting-sources user' / with '--strict-mcp-config'" "2 2 2" \
  "$(claude_args_summary)"
check "S4 every --setting-sources value is exactly 'user'" 0 \
  "$(nc | grep -oE -- '--setting-sources[= ][^ "]*' | grep -cvxF -- '--setting-sources user' || true)"
check "S4 no --setting-sources value names project or local" 0 \
  "$(nc | grep -oE -- '--setting-sources[= ][^ "]*' | cnt -E 'project|local')"
check "G9 subprocess environment scrub set on both agent steps" 2 \
  "$(nc | cnt "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1'")"

echo "Agent command isolation"
# Non-comment lines of the isolation step in JOB (from its name line to the
# next step at the same indent).
isolation_step() {
  awk -v job="$1" '
    /^jobs:/ { injobs = 1 }
    injobs && /^  [a-z][a-z-]*:[[:space:]]*$/ { cur = $1; sub(/:$/, "", cur) }
    cur == job && /^      - name: Install agent command isolation$/ { on = 1; print; next }
    on && /^      - / { on = 0 }
    on && $0 !~ /^[[:space:]]*#/ { print }
  ' "$F"
}
for job in fix-review-feedback fix-failing-checks; do
  check_before "I1 $job: isolation install precedes checkout" "$job" \
    'name: Install agent command isolation' 'uses: actions/checkout@'
  check_before "I1 $job: requester gate precedes isolation install" "$job" \
    'id: authz' 'name: Install agent command isolation'
  check "I2 $job: isolation step defined once, gated on the requester check, no continue-on-error" "1 1 0" \
    "$(isolation_step "$job" | cnt '^      - name:') $(isolation_step "$job" | cnt "steps.authz.outputs.proceed == 'true'") $(isolation_step "$job" | cnt 'continue-on-error')"
  check "I3 $job: isolation step installs exactly bubblewrap and socat" "1 0" \
    "$(isolation_step "$job" | cnt -E 'apt-get install -y --no-install-recommends bubblewrap socat;') $(isolation_step "$job" | cnt -E 'allow-unauthenticated|add-apt-repository|sources\.list|apt-key')"
  check "I4 $job: isolation step exits non-zero when the install fails" "2" \
    "$(isolation_step "$job" | cnt '^ *exit 1$')"
done
check "I5 isolation step defined twice in the workflow" 2 \
  "$(nc | cnt 'name: Install agent command isolation')"
for cmd in node python python3 bash sh zsh perl ruby npx npm pnpm yarn bun deno make go cargo curl wget env xargs; do
  for pat in "Bash($cmd)" "Bash($cmd *)"; do
    check "I6 each --disallowedTools line includes $pat" 0 \
      "$(nc | grep -- '--disallowedTools' | grep -cvF "$pat" || true)"
  done
done
check "I6 each --disallowedTools line includes Bash(python*)" 0 \
  "$(nc | grep -- '--disallowedTools' | grep -cvF 'Bash(python*)' || true)"
for pat in 'Bash(exec *)' 'Bash(eval *)' 'Bash(source *)' 'Bash(. *)' 'Bash(command *)' 'Bash(/*)' 'Bash(./*)' 'Bash(awk *)' 'Bash(sed *)' 'Bash(php *)'; do
  check "I7 each --disallowedTools line includes $pat" 0 \
    "$(nc | grep -- '--disallowedTools' | grep -cvF "$pat" || true)"
done

echo "File tool scope"
check "A1 command list has no bare Edit or Write entry" 0 \
  "$(allow_entries | cnt -E '^(Edit|Write)$')"
check "A1 scoped Edit(./**) allowed on both agent steps" 2 \
  "$(nc | grep -- '--allowedTools' | cnt -F 'Edit(./**)')"
check "A1 two --disallowedTools lines" 2 \
  "$(nc | cnt -- '--disallowedTools')"
check "A1 each --disallowedTools line includes Edit(~/.gitconfig)" 0 \
  "$(nc | grep -- '--disallowedTools' | grep -cvF 'Edit(~/.gitconfig)' || true)"
check "A1 each --disallowedTools line includes Edit(~/.config/**)" 0 \
  "$(nc | grep -- '--disallowedTools' | grep -cvF 'Edit(~/.config/**)' || true)"
check "A1 each --disallowedTools line includes Edit(.git/**)" 0 \
  "$(nc | grep -- '--disallowedTools' | grep -cvF 'Edit(.git/**)' || true)"
for pat in 'Bash(gh pr * --repo*)' 'Bash(gh pr * -R*)' 'Bash(gh run * --repo*)' 'Bash(gh run * -R*)'; do
  check "R1 each --disallowedTools line includes $pat" 0 \
    "$(nc | grep -- '--disallowedTools' | grep -cvF "$pat" || true)"
done
check "R1 no --allowedTools line carries --repo or -R" 0 \
  "$(nc | grep -- '--allowedTools' | grep -cE -- '--repo| -R ' || true)"
for pat in 'Bash(cd *)' 'Bash(pushd *)' 'Bash(git -C *)' 'Bash(git -c *)' 'Bash(git --git-dir*)' 'Bash(git --work-tree*)' 'Bash(git --exec-path*)' 'Bash(git -*)'; do
  check "N1 each --disallowedTools line includes $pat" 0 \
    "$(nc | grep -- '--disallowedTools' | grep -cvF "$pat" || true)"
done
for pat in 'Edit(**/.git)' 'Edit(**/.git/**)' 'Bash(git *--output*)' 'Bash(gh pr comment *--body-file*)' 'Bash(gh pr comment * -F*)'; do
  check "B2/M1/m4 each --disallowedTools line includes $pat" 0 \
    "$(nc | grep -- '--disallowedTools' | grep -cvF "$pat" || true)"
done
# With the policy enforced the settings come from the hook step's file, which
# carries the same permission (checked in the hook section below); with no
# policy the inline value stays.
check "m6 both agent steps fall back to blocking writes outside the working directory" 2 \
  "$(nc | cnt -F "settings: \${{ steps.hook.outputs.settings || '{\"permissions\":{\"blockWritesOutsideWorkingDirectories\":true}}' }}")"

echo "Requester gate and dependency-bot list"
check "G11 dependency-bot list defined once" 1 \
  "$(nc | cnt 'dependabot\[bot\]')"
check "S4 dependency-bot list variable defined once" 1 \
  "$(nc | cnt '^[[:space:]]*DEPENDENCY_BOT_LOGINS:')"
check "G12 permission lookups / steps gated on the requester check" "2 10" \
  "$(nc | cnt 'getCollaboratorPermissionLevel') $(nc | cnt "steps.authz.outputs.proceed == 'true'")"

echo "Workflow-wide"
check "G13 id-token: write kept on both privileged jobs" 2 \
  "$(nc | cnt 'id-token: write')"
check "G15 every action reference is pinned to a full commit SHA with a version comment" 0 \
  "$(nc | grep -E '^[[:space:]]*(- )?uses:' | grep -cvE '@[0-9a-f]{40} # v[0-9]' || true)"

echo "git_auth output"
# git_auth's stdout is captured by callers ($(git_auth ls-remote ... | cut -f1)),
# so it must print nothing of its own.
GA_FILE="$(mktemp)"
awk '/^ *git_auth\(\) \{/ { p = 1 } p { print } p && /^ *\}/ { exit }' "$F" > "$GA_FILE"
SHA40="0123456789abcdef0123456789abcdef01234567"
git() { printf '%s\trefs/heads/x\n' "$SHA40"; }
GIT_BASIC="ZHVtbXk="
GITHUB_SERVER_URL="https://example.invalid"
# shellcheck disable=SC1090
. "$GA_FILE"
GOT="$(set +u; git_auth ls-remote o r | cut -f1)"
rm -f "$GA_FILE"
if [ "$GOT" = "$SHA40" ] && [ "${#GOT}" -eq 40 ]; then
  pass "B1 captured git_auth output is exactly the 40-hex SHA"
else
  fail "B1 captured git_auth output is exactly the 40-hex SHA (got: $GOT)"
fi
unset -f git

echo "Requester defaults"
# Lines of the allowed_bots input's declaration (its key down to the next input).
check "H1 allowed_bots input defaults to the empty string" "''" \
  "$(nc | awk '/^      allowed_bots:/ { on = 1; next } on && /^      [a-z_]+:/ { on = 0 } on && /^        default:/ { print $2 }')"
# The trigger in this repo must not open the bot list: no allowed_bots value and no '*'.
nct() { grep -vE '^[[:space:]]*#' "$T" || true; }
check "H1 trigger sets no allowed_bots and no '*' value" "0 0" \
  "$(nct | cnt 'allowed_bots') $(nct | cnt -E "['\"]\\*['\"]")"
check "H1 no non-comment '*' default or fallback for allowed_bots in the workflow" 0 \
  "$(nc | cnt -E "allowed_bots.*default.*'\\*'|default: '\\*'")"

echo "Failing-checks fixer is off by default"
# The input's declaration lines (its key down to the next input or `secrets:`).
check "F1 fix_failing_checks input has type boolean and default false" "boolean false" \
  "$(nc | awk '/^      fix_failing_checks:/ { on = 1; next } on && /^      [a-z_]+:|^    secrets:/ { on = 0 } on && /^        type:/ { t = $2 } on && /^        default:/ { d = $2 } END { print t " " d }')"
# The job-level `if:` of JOB, non-comment lines from `if:` to `runs-on:`.
job_if() {
  nc | awk -v job="$1" '
    /^jobs:/ { injobs = 1 }
    injobs && /^  [a-z][a-z-]*:[[:space:]]*$/ { cur = $1; sub(/:$/, "", cur); on = 0 }
    cur == job && /^    if:/ { on = 1 }
    cur == job && /^    runs-on:/ { on = 0 }
    on { print }
  '
}
check "F2 dispatch-failing-checks if: requires fix_failing_checks == true" 1 \
  "$(job_if dispatch-failing-checks | cnt -F 'inputs.fix_failing_checks == true')"
check "F3 fix-failing-checks if: requires fix_failing_checks == true" 1 \
  "$(job_if fix-failing-checks | cnt -F 'inputs.fix_failing_checks == true')"
check "F4 trigger does not set fix_failing_checks" 0 \
  "$(nct | cnt 'fix_failing_checks')"

SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT

echo "Dispatcher requester guard (extracted shell function, stubbed gh)"
# The function's text, from its definition line to the closing brace at the
# same indent; the Actions expression for the repository is filled in.
awk '
  !on && /^ *actor_permitted\(\) \{/ { match($0, /^ */); ind = RLENGTH; on = 1 }
  on { print }
  on && match($0, /^ */) && RLENGTH == ind && /^ *\}$/ { exit }
' "$F" | sed 's/\${{ github.repository }}/o\/r/' > "$SCRATCH/actor_permitted.sh"
if [ -s "$SCRATCH/actor_permitted.sh" ]; then
  pass "H1 dispatcher guard is a function that can be extracted"
else
  fail "H1 dispatcher guard is a function that can be extracted (actor_permitted not found)"
fi
# gh stub: GH_MODE=error fails like an API error; otherwise prints GH_JSON.
GH_LOG="$SCRATCH/gh.log"
gh() { echo "$*" >> "$GH_LOG"; if [ "$GH_MODE" = "error" ]; then return 1; fi; printf '%s' "$GH_JSON"; }
# dispatch ACTOR ALLOWED_BOTS MODE JSON -> allow | deny | missing
dispatch() {
  [ -s "$SCRATCH/actor_permitted.sh" ] || { echo missing; return; }
  : > "$GH_LOG"
  (
    ACTOR="$1"; ALLOWED_BOTS="$2"; GH_MODE="$3"; GH_JSON="$4"
    # shellcheck disable=SC1090
    . "$SCRATCH/actor_permitted.sh"
    if actor_permitted; then echo allow; else echo deny; fi
  )
}
check "H1 dispatcher: human with read access only is refused" deny \
  "$(dispatch alice '' json '{"permission":"read","role_name":"read"}')"
check "H1 dispatcher: human with triage is refused" deny \
  "$(dispatch alice '' json '{"permission":"read","role_name":"triage"}')"
check "H1 dispatcher: human with write is permitted" allow \
  "$(dispatch alice '' json '{"permission":"write","role_name":"write"}')"
check "H1 dispatcher: human with maintain is permitted" allow \
  "$(dispatch alice '' json '{"permission":"write","role_name":"maintain"}')"
check "H1 dispatcher: human with admin is permitted" allow \
  "$(dispatch alice '' json '{"permission":"admin","role_name":"admin"}')"
check "H1 dispatcher: permission API error is refused" deny \
  "$(dispatch alice '' error '')"
check "H1 dispatcher: empty permission answer is refused" deny \
  "$(dispatch alice '' json '{}')"
check "H1 dispatcher: unexpected permission value is refused" deny \
  "$(dispatch alice '' json '{"permission":"superuser","role_name":"owner"}')"
check "H1 dispatcher: unparseable permission answer is refused" deny \
  "$(dispatch alice '' json 'not json' 2>/dev/null)"
check "H1 dispatcher: login with path characters is refused without an API call" "deny 0" \
  "$(dispatch '../x' '' json '{"permission":"admin"}') $(wc -l < "$GH_LOG" | tr -d ' ')"
check "H1 dispatcher: the permission is read from the collaborators endpoint for the actor" "1" \
  "$(dispatch alice '' json '{"permission":"write"}' > /dev/null; cnt -F 'api repos/o/r/collaborators/alice/permission' < "$GH_LOG")"
check "H1 dispatcher: bot not named with the empty default is refused" deny \
  "$(dispatch 'other[bot]' '' json '{}')"
check "H1 dispatcher: bot not in a non-empty list is refused" deny \
  "$(dispatch 'other[bot]' 'claude[bot],my-reviewer[bot]' json '{}')"
check "H1 dispatcher: named bot is permitted" allow \
  "$(dispatch 'my-reviewer[bot]' 'claude[bot], my-reviewer[bot]' json '{}')"
check "H1 dispatcher: explicit '*' still permits a bot" allow \
  "$(dispatch 'other[bot]' '*' json '{}')"
check "H1 dispatcher: a bot never reaches the permission API" 0 \
  "$(dispatch 'my-reviewer[bot]' 'my-reviewer[bot]' json '{}' > /dev/null; wc -l < "$GH_LOG" | tr -d ' ')"
unset -f gh

echo "Requester scripts in both Claude jobs (extracted github-script, stubbed API)"
# The body of the github-script step with id authz in JOB, dedented.
authz_script() {
  awk -v job="$1" '
    /^jobs:/ { injobs = 1 }
    injobs && /^  [a-z][a-z-]*:[[:space:]]*$/ { cur = $1; sub(/:$/, "", cur) }
    cur == job && /^        id: authz$/ { seen = 1 }
    cur == job && seen && /^          script: \|$/ { on = 1; next }
    on && /^            / { sub(/^            /, ""); print; next }
    on && /^[[:space:]]*$/ { print; next }
    on { exit }
  ' "$F"
}
cat > "$SCRATCH/run-authz.cjs" <<'JSEOF'
// usage: node run-authz.cjs SCRIPT_FILE SCENARIO_JSON ; prints proceed=<true|false|error>
const fs = require('fs');
const body = fs.readFileSync(process.argv[2], 'utf8');
const s = JSON.parse(process.argv[3]);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
let proceed = 'unset';
const core = {
  setOutput: (k, v) => { if (k === 'proceed') proceed = v; },
  info: () => {}, warning: () => {}
};
const github = {
  rest: {
    pulls: {
      get: async () => {
        if (s.headRef === 'error') throw new Error('boom');
        const ref = s.headRef === undefined ? 'feature/ok-1.2_x' : s.headRef;
        return { data: { user: { login: s.prAuthor || 'author' }, head: { ref } } };
      }
    },
    repos: {
      getCollaboratorPermissionLevel: async () => {
        if (s.perm === 'error') throw new Error('boom');
        if (s.perm === 'nodata') return {};
        return { data: s.perm };
      }
    }
  }
};
const context = {
  repo: { owner: 'o', repo: 'r' },
  actor: s.actor,
  payload: {
    pull_request: { number: 7, user: { login: s.prAuthor || 'author' } },
    review: { user: { login: s.actor, type: s.actor.endsWith('[bot]') ? 'Bot' : 'User' } }
  }
};
process.env.ALLOWED_BOTS = s.allowed;
process.env.DEPENDENCY_BOT_LOGINS = 'dependabot[bot],renovate[bot]';
process.env.PR_NUMBER = '7';
new AsyncFunction('github', 'core', 'context', body)(github, core, context)
  .then(() => console.log(proceed), () => console.log('error'));
JSEOF
# authz JOB ACTOR ALLOWED PERM_JSON [HEAD_REF] -> true | false | error | missing
# HEAD_REF defaults to a normal branch name; the literal word error makes the
# pull request lookup fail.
authz() {
  authz_script "$1" > "$SCRATCH/authz-$1.js"
  [ -s "$SCRATCH/authz-$1.js" ] || { echo missing; return; }
  local scenario
  scenario=$(jq -cn --arg actor "$2" --arg allowed "$3" --argjson perm "$4" \
    '{actor: $actor, allowed: $allowed, perm: $perm}')
  if [ "$#" -ge 5 ]; then
    scenario=$(printf '%s' "$scenario" | jq -c --arg ref "$5" '. + {headRef: $ref}')
  fi
  node "$SCRATCH/run-authz.cjs" "$SCRATCH/authz-$1.js" "$scenario"
}
for job in fix-review-feedback fix-failing-checks; do
  check "H1 $job: human with read access only is refused" false \
    "$(authz "$job" alice '' '{"permission":"read","role_name":"read"}')"
  check "H1 $job: human with write is permitted" true \
    "$(authz "$job" alice '' '{"permission":"write","role_name":"write"}')"
  check "H1 $job: human with maintain is permitted" true \
    "$(authz "$job" alice '' '{"permission":"write","role_name":"maintain"}')"
  check "H1 $job: human with admin is permitted" true \
    "$(authz "$job" alice '' '{"permission":"admin","role_name":"admin"}')"
  check "H1 $job: permission API error is refused (no throw)" false \
    "$(authz "$job" alice '' '"error"')"
  check "H1 $job: empty permission answer is refused" false \
    "$(authz "$job" alice '' '{}')"
  check "H1 $job: missing permission data is refused" false \
    "$(authz "$job" alice '' '"nodata"')"
  check "H1 $job: unexpected permission value is refused" false \
    "$(authz "$job" alice '' '{"permission":"superuser","role_name":"owner"}')"
  check "H1 $job: bot not named with the empty default is refused" false \
    "$(authz "$job" 'other[bot]' '' '{}')"
  check "H1 $job: bot not in a non-empty list is refused" false \
    "$(authz "$job" 'other[bot]' 'claude[bot]' '{}')"
  check "H1 $job: named bot is permitted" true \
    "$(authz "$job" 'my-reviewer[bot]' 'claude[bot],my-reviewer[bot]' '{}')"
  check "H1 $job: explicit '*' still permits a bot" true \
    "$(authz "$job" 'other[bot]' '*' '{}')"
done
check "H1 fix-failing-checks: github-actions[bot] still passes with the empty default" true \
  "$(authz fix-failing-checks 'github-actions[bot]' '' '{}')"

echo "Head branch name check, review job (extracted github-script, stubbed API)"
# The tag-mode action puts the branch name unencoded into API URLs, so the
# review job's requester step refuses names outside [A-Za-z0-9._/-].
W='{"permission":"write","role_name":"write"}'
check "D1 fix-review-feedback: ordinary branch name passes" true \
  "$(authz fix-review-feedback alice '' "$W" 'feature/ok-1.2_x')"
check "D1 fix-review-feedback: name with '#' is refused" false \
  "$(authz fix-review-feedback alice '' "$W" 'main#x')"
check "D1 fix-review-feedback: empty name is refused" false \
  "$(authz fix-review-feedback alice '' "$W" '')"
check "D1 fix-review-feedback: name with a leading '-' is refused" false \
  "$(authz fix-review-feedback alice '' "$W" '-x')"
check "D1 fix-review-feedback: name containing '..' is refused" false \
  "$(authz fix-review-feedback alice '' "$W" 'a..b')"
check "D1 fix-review-feedback: name with '?' or '%' is refused" "false false" \
  "$(authz fix-review-feedback alice '' "$W" 'a?b') $(authz fix-review-feedback alice '' "$W" 'a%23b')"
check "D1 fix-review-feedback: pull request lookup error is refused" false \
  "$(authz fix-review-feedback alice '' "$W" 'error')"
check "D1 fix-review-feedback: bad name is refused for an allowed bot too" false \
  "$(authz fix-review-feedback 'my-reviewer[bot]' 'my-reviewer[bot]' '{}' 'main#x')"

echo "Trigger path policy"
# The trigger's denied_paths value: the non-comment lines under `denied_paths: |`.
trigger_denied() {
  nct | awk '/^      denied_paths: \|$/ { on = 1; next } on && /^        / { sub(/^ +/, ""); print; next } on { exit }'
}
check "H2 trigger denies workflow files (.github/workflows/**)" 1 \
  "$(trigger_denied | cnt -Fx '.github/workflows/**')"
check "H2 trigger denies composite action files (.github/actions/**)" 1 \
  "$(trigger_denied | cnt -Fx '.github/actions/**')"

echo "Agent commit branch and default branch snapshot"
# Non-comment lines of the step named NAME in job fix-failing-checks (from its
# name line to the next step at the same indent).
fixer_step() {
  awk -v name="$1" '
    /^jobs:/ { injobs = 1 }
    injobs && /^  [a-z][a-z-]*:[[:space:]]*$/ { cur = $1; sub(/:$/, "", cur) }
    cur == "fix-failing-checks" && $0 == "      - name: " name { on = 1 }
    on && /^      - name:/ && $0 != "      - name: " name { on = 0 }
    on && $0 !~ /^[[:space:]]*#/ { print }
  ' "$F"
}
# The agent step's own env block: the lines between its `env:` and `with:`.
agent_env() { fixer_step "Fix failing checks" | awk '/^        env:/ { on = 1; next } /^        with:/ { on = 0 } on { print }'; }
# The agent runs in agent mode on repository_dispatch only in fix-failing-checks;
# the review job runs the action in tag mode, where the action reads the pull
# request's branch itself. So fix-failing-checks holds exactly one agent-mode step.
check "C1 fix-failing-checks has exactly one claude-code-action step" 1 \
  "$(fixer_step 'Fix failing checks' | cnt 'claude-code-action@')"
check "C1 every agent-mode claude-code-action step sets CLAUDE_BRANCH from the resolved pull request head ref" 1 \
  "$(agent_env | cnt -Fx '          CLAUDE_BRANCH: ${{ steps.pr.outputs.head_ref }}')"
check "C1 CLAUDE_BRANCH is set nowhere else in the workflow" 1 \
  "$(nc | cnt 'CLAUDE_BRANCH')"
check "C1 the head ref expression appears only as an env value, never inside a run: line" 0 \
  "$(nc | grep -F 'steps.pr.outputs.head_ref' | grep -cvE '^[[:space:]]+[A-Z_]+: \$\{\{ steps\.pr\.outputs\.head_ref \}\}$' || true)"
check_before "C2 default branch snapshot step precedes the agent step" fix-failing-checks \
  'name: Record default branch head before autofix' 'claude-code-action@'
check_before "C2 default branch comparison step follows the agent step" fix-failing-checks \
  'claude-code-action@' 'name: Check default branch head after autofix'
check_before "C2 default branch comparison precedes the hard gate" fix-failing-checks \
  'name: Check default branch head after autofix' 'name: Enforce path policy'
check "C2 the agent step runs only when the default branch snapshot succeeded" 1 \
  "$(fixer_step 'Fix failing checks' | cnt -F "steps.default_before.outcome == 'success'")"
check "C2 the comparison runs after a failed agent step too and only with a snapshot" 1 \
  "$(fixer_step 'Check default branch head after autofix' | cnt -Fx "        if: always() && steps.default_before.outcome == 'success'")"
check "C2 both default branch steps are defined once" "1 1" \
  "$(nc | cnt 'name: Record default branch head before autofix') $(nc | cnt 'name: Check default branch head after autofix')"

echo "Default branch comparison (extracted shell, stubbed gh)"
# The comparison step's run: block, dedented.
fixer_step "Check default branch head after autofix" \
  | awk '/^        run: \|$/ { on = 1; next } on && /^          / { sub(/^          /, ""); print }' > "$SCRATCH/default_after.sh"
if [ -s "$SCRATCH/default_after.sh" ]; then
  pass "C3 default branch comparison is a run block that can be extracted"
else
  fail "C3 default branch comparison is a run block that can be extracted (not found)"
fi
mkdir -p "$SCRATCH/bin"
# gh stub: GH_MODE=error fails like an API error; otherwise prints GH_SHA_AFTER.
printf '%s\n' '#!/usr/bin/env bash' \
  'if [ "${GH_MODE:-}" = "error" ]; then echo "gh: HTTP 500" >&2; exit 1; fi' \
  'printf "%s\n" "$GH_SHA_AFTER"' > "$SCRATCH/bin/gh"
chmod +x "$SCRATCH/bin/gh"
SHA_A="0123456789abcdef0123456789abcdef01234567"
SHA_B="89abcdef0123456789abcdef0123456789abcdef"
# compare MODE SHA_AFTER -> "<exit code> <::error:: line count>"
compare() {
  [ -s "$SCRATCH/default_after.sh" ] || { echo missing; return; }
  local out rc
  set +e
  out=$(PATH="$SCRATCH/bin:$PATH" GH_MODE="$1" GH_SHA_AFTER="$2" REPO=o/r DEFAULT_BRANCH=main BEFORE_SHA="$SHA_A" \
    bash "$SCRATCH/default_after.sh" 2>&1)
  rc=$?
  set -e
  echo "$rc $(printf '%s\n' "$out" | cnt '^::error::')"
}
check "C3 default branch unchanged passes" "0 0" "$(compare ok "$SHA_A")"
check "C3 default branch moved fails with one ::error::" "1 1" "$(compare ok "$SHA_B")"
check "C3 API error fails closed with one ::error::" "1 1" "$(compare error '')"
check "C3 empty answer fails closed" "1 1" "$(compare ok '')"

echo "Head branch name check, fixer job (extracted shell, stubbed gh)"
# The pr step's run: block, dedented, with the repository expression filled in.
fixer_step "Read dispatch payload and re-check preconditions" \
  | awk '/^        run: \|$/ { on = 1; next } on && /^          / { sub(/^          /, ""); print }' \
  | sed 's/\${{ github.repository }}/o\/r/' > "$SCRATCH/pr_step.sh"
if [ -s "$SCRATCH/pr_step.sh" ]; then
  pass "D2 fixer precondition step is a run block that can be extracted"
else
  fail "D2 fixer precondition step is a run block that can be extracted (not found)"
fi
mkdir -p "$SCRATCH/bin-pr"
# gh stub: `gh pr view` prints GH_PR_INFO; `gh api` (the failing-check count) prints 1.
printf '%s\n' '#!/usr/bin/env bash' \
  'if [ "$1" = "pr" ]; then printf "%s\n" "$GH_PR_INFO"; else echo 1; fi' > "$SCRATCH/bin-pr/gh"
chmod +x "$SCRATCH/bin-pr/gh"
# fixer_pr HEAD_REF -> proceed value the step wrote last (true | false)
fixer_pr() {
  [ -s "$SCRATCH/pr_step.sh" ] || { echo missing; return; }
  local info out
  info=$(jq -cn --arg ref "$1" --arg sha "$SHA_A" \
    '{state: "OPEN", baseRefName: "main", headRefName: $ref, headRefOid: $sha, isCrossRepository: false, labels: []}')
  out="$SCRATCH/pr_out"
  : > "$out"
  set +e
  PATH="$SCRATCH/bin-pr:$PATH" GH_PR_INFO="$info" GITHUB_OUTPUT="$out" PR_NUMBER=7 HEAD_SHA="$SHA_A" \
    SOURCE=test STOP_LABEL=stop GH_TOKEN=x bash "$SCRATCH/pr_step.sh" > /dev/null 2>&1
  set -e
  grep '^proceed=' "$out" | tail -1 | sed 's/^proceed=//'
}
check "D2 fix-failing-checks: ordinary branch name passes" true "$(fixer_pr 'feature/ok-1.2_x')"
check "D2 fix-failing-checks: name with '#' is refused" false "$(fixer_pr 'main#x')"
check "D2 fix-failing-checks: empty name is refused" false "$(fixer_pr '')"
check "D2 fix-failing-checks: name with a leading '-' is refused" false "$(fixer_pr '-x')"
check "D2 fix-failing-checks: name containing '..' is refused" false "$(fixer_pr 'a..b')"
check "D2 fix-failing-checks: name with '?' or '%' is refused" "false false" \
  "$(fixer_pr 'a?b') $(fixer_pr 'a%23b')"
check "D2 fix-failing-checks: name with a space is refused" false "$(fixer_pr 'a b')"

echo "Path policy hook (structure)"
HOOK_STEP="Install path policy hook"
REPORT_STEP="Report blocked writes"
AGENT_NAME_fix_review_feedback="Fix review feedback"
AGENT_NAME_fix_failing_checks="Fix failing checks"
# Non-comment lines of the step NAME in JOB (from its name line to the next
# step at the same indent).
step_of() {
  awk -v job="$1" -v name="$2" '
    /^jobs:/ { injobs = 1 }
    injobs && /^  [a-z][a-z-]*:[[:space:]]*$/ { cur = $1; sub(/:$/, "", cur) }
    cur == job && $0 == "      - name: " name { on = 1; print; next }
    on && /^      - / { on = 0 }
    on && $0 !~ /^[[:space:]]*#/ { print }
  ' "$F"
}
# The run: block of that step with comments kept, dedented.
run_of() {
  awk -v job="$1" -v name="$2" '
    /^jobs:/ { injobs = 1 }
    injobs && /^  [a-z][a-z-]*:[[:space:]]*$/ { cur = $1; sub(/:$/, "", cur) }
    cur == job && $0 == "      - name: " name { on = 1; next }
    on && /^      - / { exit }
    on && /^        run: \|$/ { inrun = 1; next }
    inrun && /^          / { sub(/^          /, ""); print; next }
    inrun && /^[[:space:]]*$/ { print ""; next }
    inrun { exit }
  ' "$F"
}
for job in fix-review-feedback fix-failing-checks; do
  agent_name_var="AGENT_NAME_${job//-/_}"
  AGENT_STEP="${!agent_name_var}"
  check "H3 $job: hook step defined once with id hook" "1 1" \
    "$(step_of "$job" "$HOOK_STEP" | cnt -Fx '      - name: Install path policy hook') $(step_of "$job" "$HOOK_STEP" | cnt -Fx '        id: hook')"
  check "H3 $job: hook installed only when the policy is enforced and the attempt cap passed" 1 \
    "$(step_of "$job" "$HOOK_STEP" | cnt -Fx "        if: steps.attempts.outputs.proceed == 'true' && steps.policy.outputs.enforce == 'true'")"
  check_before "H3 $job: policy parse precedes the hook install" "$job" \
    'id: policy' 'name: Install path policy hook'
  check_before "H3 $job: hook install precedes the agent step" "$job" \
    'name: Install path policy hook' 'claude-code-action@'
  check_before "H3 $job: hard gate precedes the blocked-writes report" "$job" \
    'name: Enforce path policy' 'name: Report blocked writes'
  check_before "H3 $job: blocked-writes report precedes the failure comment" "$job" \
    'name: Report blocked writes' 'name: Notify on autofix failure'
  check "H3 $job: the agent step takes its settings from the hook step and runs only when an enforced policy got its hook" "1 1" \
    "$(step_of "$job" "$AGENT_STEP" | cnt -F 'settings: ${{ steps.hook.outputs.settings ||') $(step_of "$job" "$AGENT_STEP" | cnt -F "(steps.policy.outputs.enforce != 'true' || steps.hook.outcome == 'success')")"
  check "H3 $job: the report step runs after any outcome, only when the hook was installed" 1 \
    "$(step_of "$job" "$REPORT_STEP" | cnt -Fx "        if: always() && steps.hook.outcome == 'success'")"
  # The hard gate is the backstop and stays as it was: still the same matcher
  # call, still gated on the pre-run snapshot, and not aware of the hook.
  check "H3 $job: hard gate still runs the matcher in check mode, always(), and does not mention the hook" "1 1 0" \
    "$(step_of "$job" 'Enforce path policy' | cnt -F 'pathpolicy.py" check "$RUNNER_TEMP/denied_paths.txt"') $(step_of "$job" 'Enforce path policy' | cnt -Fx "        if: always() && steps.before.outcome == 'success'") $(step_of "$job" 'Enforce path policy' | cnt -i 'hook')"
  check "H3 $job: the hook step writes only under \$RUNNER_TEMP (hook, denial log, settings)" "3 0" \
    "$(step_of "$job" "$HOOK_STEP" | grep -E '(^|[^>])> "|cat > "' | cnt 'RUNNER_TEMP/autofix-') $(step_of "$job" "$HOOK_STEP" | grep -E '(^|[^>])> "|cat > "' | grep -v 'RUNNER_TEMP/autofix-' | cnt -v '^$')"
  run_of "$job" "$HOOK_STEP" > "$SCRATCH/hook_install.$job.sh"
done
check "H3 the hook step's script is identical in both jobs" 0 \
  "$(diff "$SCRATCH/hook_install.fix-review-feedback.sh" "$SCRATCH/hook_install.fix-failing-checks.sh" | cnt '^[<>]')"
check "H3 the settings name exactly the two remote-writing tools, as one exact list, in both jobs" 2 \
  "$(nc | cnt -F '"mcp__github_file_ops__commit_files|mcp__github_file_ops__delete_files" "$HOOK_CMD"')"
# Every tool the agent is allowed that writes to the remote is one of the two
# the hook matches: the only mcp__ entries in the lists are those two, once per
# agent step (the other write-capable entries are PR comments and labels).
check "H3 the only mcp__ entries in the command lists are the two hooked tools, twice each" "4 0" \
  "$(allow_entries | cnt '^mcp__') $(allow_entries | grep '^mcp__' | grep -cvxE 'mcp__github_file_ops__(commit|delete)_files' || true)"
check "H3 the report step is defined once per job and fails the job with one error line" "2 2" \
  "$(nc | cnt 'name: Report blocked writes') $(nc | cnt -F 'echo "::error::Claude autofix tried to write paths denied by denied_paths')"

echo "Path policy hook (extracted install step and hook command)"
# The real matcher, as the policy step writes it.
run_of fix-review-feedback "Parse and validate path policy" \
  | awk '/^cat > "\$RUNNER_TEMP\/pathpolicy.py" <<'"'"'PYEOF'"'"'$/ { on = 1; next } on && /^PYEOF$/ { exit } on { print }' \
  > "$SCRATCH/pathpolicy.real.py"
if [ -s "$SCRATCH/pathpolicy.real.py" ]; then
  pass "H3 the matcher script can be extracted from the policy step"
else
  fail "H3 the matcher script can be extracted from the policy step (not found)"
fi
# The matcher needs pathspec. Without it the real matcher exits 1 on import,
# which reads as "violations" and would make every deny case pass for the
# wrong reason, so the cases that use it run only when pathspec is importable.
# On CI (CI=true) it is installed at the workflow's own pin, into scratch, and
# a missing module fails the run instead of skipping it.
PATHSPEC_PIN="$(nc | grep -oE 'pathspec==[0-9.]+' | head -1)"
PATHSPEC_REQ="$(dirname "$0")/requirements-pathspec.txt"
# The install is hash-pinned: the committed requirements file holds the one
# wheel's sha256, and its version must be the workflow's own pin (nc | sort -u
# gives one line only when every pip pin in the workflow agrees).
check "H3 the workflow pins pathspec once, and the hashed requirements file pins the same version" "1 1 $PATHSPEC_PIN" \
  "$(nc | grep -oE 'pathspec==[0-9.]+' | sort -u | wc -l | tr -d ' ') $(grep -cE "^$PATHSPEC_PIN --hash=sha256:[0-9a-f]{64}\$" "$PATHSPEC_REQ") $(grep -oE '^pathspec==[0-9.]+' "$PATHSPEC_REQ")"
if ! python3 -P -c 'import pathspec' 2> /dev/null && [ "${CI:-}" = "true" ] && [ -n "$PATHSPEC_PIN" ]; then
  # Wheel only, hash required, no dependencies: nothing runs a build backend or
  # resolves anything the file does not name. pip's output is left visible.
  python3 -P -m pip install --require-hashes --no-deps --only-binary=:all: --target "$SCRATCH/pylib" -r "$PATHSPEC_REQ"
  export PYTHONPATH="$SCRATCH/pylib${PYTHONPATH:+:$PYTHONPATH}"
fi
if python3 -P -c 'import pathspec' 2> /dev/null; then
  HAVE_PATHSPEC=1
else
  HAVE_PATHSPEC=0
fi
if [ "$HAVE_PATHSPEC" = 0 ]; then
  if [ "${CI:-}" = "true" ]; then
    fail "H3 pathspec is importable on CI, so the real-matcher hook cases run"
  else
    echo "  skip: pathspec is not installed here; the real-matcher hook cases need it and run on CI"
  fi
fi

sha256_of() { if command -v sha256sum > /dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

# A stand-in for the matcher's protocol only (mode and policy file as arguments,
# NUL-delimited paths on stdin, exit 0 / 1 with violations on stdout), matching
# exact entries and 'dir/**' prefixes. It lets the hook's own logic run without
# pathspec; the real matcher runs the same cases when pathspec is importable.
cat > "$SCRATCH/pathpolicy.stub.py" <<'PYEOF'
import sys
pats = [l.strip() for l in open(sys.argv[2]).read().splitlines() if l.strip() and not l.strip().startswith("#")]
hits = []
for raw in sys.stdin.buffer.read().split(b"\0"):
    if not raw:
        continue
    f = raw.decode("utf-8", "surrogateescape")
    if any(f == p or (p.endswith("/**") and f.startswith(p[:-2])) for p in pats) and f not in hits:
        hits.append(f)
print("\n".join(hits))
sys.exit(1 if hits else 0)
PYEOF
printf 'import sys\nsys.exit(3)\n' > "$SCRATCH/pathpolicy.error3.py"
printf 'import sys\nsys.exit(1)\n' > "$SCRATCH/pathpolicy.crash.py"
POLICY='# the policy
.github/**
secrets/key.pem'

# hook_fixture DIR MATCHER_FILE POLICY_TEXT: the files the policy step and the
# hook step leave in $RUNNER_TEMP, made by running the extracted install step.
hook_fixture() {
  rm -rf "$1"
  mkdir -p "$1"
  cp "$2" "$1/pathpolicy.py"
  printf '%s\n' "$3" > "$1/denied_paths.txt"
  : > "$1/out"
  # The checkout the tools write into: a denied directory, a clean directory
  # and regular files.
  mkdir -p "$1/ws/.github/workflows" "$1/ws/secrets" "$1/ws/src" "$1/ws/docs"
  : > "$1/ws/.github/workflows/ci.yml"
  : > "$1/ws/secrets/key.pem"
  : > "$1/ws/src/a.ts"
  : > "$1/ws/docs/b.md"
  RUNNER_TEMP="$1" GITHUB_WORKSPACE="$1/ws" SCRIPT_SHA="$(sha256_of "$1/pathpolicy.py")" GITHUB_OUTPUT="$1/out" \
    bash "$SCRATCH/hook_install.fix-review-feedback.sh" > "$1/install.log" 2>&1 || echo "install failed: $(cat "$1/install.log")"
}
# hook_run DIR STDIN_TEXT -> exit code of the hook command from the generated
# settings, run through a shell as Claude Code runs it.
hook_run() {
  local cmd rc
  cmd=$(jq -r '.hooks.PreToolUse[0].hooks[0].command' "$1/autofix-hook-settings.json")
  : > "$1/autofix-hook-denials.log"
  set +e
  printf '%s' "$2" | sh -c "$cmd" > "$1/stdout" 2> "$1/stderr"
  rc=$?
  set -e
  echo "$rc"
}
denials() { wc -l < "$1/autofix-hook-denials.log" | tr -d ' '; }
CF=mcp__github_file_ops__commit_files
DF=mcp__github_file_ops__delete_files
# call TOOL INPUT_JSON -> the hook input Claude Code sends for that call
call() { jq -cn --arg t "$1" --argjson i "$2" '{hook_event_name: "PreToolUse", tool_name: $t, tool_input: $i}'; }

# hook_suite LABEL MATCHER_FILE: every case, against that matcher.
hook_suite() {
  local L="$1" M="$2" D="$SCRATCH/hook-$1"
  hook_fixture "$D" "$M" "$POLICY"
  check "H3 [$L] commit_files with a denied path is blocked, with the path in the reason and one denial recorded" "2 1 1" \
    "$(hook_run "$D" "$(call $CF '{"files":[".github/workflows/ci.yml"],"message":"m"}')") $(cnt -F '.github/workflows/ci.yml' < "$D/stderr") $(denials "$D")"
  check "H3 [$L] delete_files with a denied path is blocked" "2 1" \
    "$(hook_run "$D" "$(call $DF '{"paths":["secrets/key.pem"],"message":"m"}')") $(denials "$D")"
  check "H3 [$L] commit_files with only clean paths passes, silently" "0 0 0" \
    "$(hook_run "$D" "$(call $CF '{"files":["src/a.ts","docs/b.md"],"message":"m"}')") $(wc -c < "$D/stderr" | tr -d ' ') $(denials "$D")"
  check "H3 [$L] delete_files with a clean path passes" 0 \
    "$(hook_run "$D" "$(call $DF '{"paths":["src/a.ts"],"message":"m"}')")"
  # A directory is not a file the matcher can judge: refused for both tools,
  # whether or not anything under it is denied, and with a trailing '/'.
  check "H3 [$L] delete_files on the directories .github and secrets, and on .github/, is blocked" "2 2 2" \
    "$(hook_run "$D" "$(call $DF '{"paths":[".github"],"message":"m"}')") $(hook_run "$D" "$(call $DF '{"paths":["secrets"],"message":"m"}')") $(hook_run "$D" "$(call $DF '{"paths":[".github/"],"message":"m"}')")"
  check "H3 [$L] delete_files on a clean directory is blocked, with the path in the reason and one denial recorded" "2 1 1" \
    "$(hook_run "$D" "$(call $DF '{"paths":["src"],"message":"m"}')") $(cnt -F "'src'" < "$D/stderr") $(denials "$D")"
  check "H3 [$L] commit_files on a directory, a trailing-slash path and a dotted spelling of a directory is blocked" "2 2 2 2" \
    "$(hook_run "$D" "$(call $CF '{"files":[".github"],"message":"m"}')") $(hook_run "$D" "$(call $CF '{"files":["src/"],"message":"m"}')") $(hook_run "$D" "$(call $CF '{"files":["./src/."],"message":"m"}')") $(hook_run "$D" "$(call $CF '{"files":["src/a.ts","docs//"],"message":"m"}')")"
  check "H3 [$L] a trailing '/' is refused even when nothing is at that path, for both tools" "2 2" \
    "$(hook_run "$D" "$(call $CF '{"files":["no/such/dir/"],"message":"m"}')") $(hook_run "$D" "$(call $DF '{"paths":["no-such-dir/"],"message":"m"}')")"
  check "H3 [$L] a directory in a mixed list blocks the whole call; a regular clean file still passes" "2 0" \
    "$(hook_run "$D" "$(call $CF '{"files":["src/a.ts","docs"],"message":"m"}')") $(hook_run "$D" "$(call $CF '{"files":["docs/b.md"],"message":"m"}')")"
  check "H3 [$L] a mixed list (clean first, denied second) is blocked as a whole" "2 1" \
    "$(hook_run "$D" "$(call $CF '{"files":["src/a.ts",".github/x.yml"],"message":"m"}')") $(cnt -F '.github/x.yml' < "$D/stderr")"
  check "H3 [$L] './', '//' and '/./' spellings of a denied path are blocked as the gate would see them" "2 2 2" \
    "$(hook_run "$D" "$(call $CF '{"files":["./.github/x.yml"],"message":"m"}')") $(hook_run "$D" "$(call $CF '{"files":[".github//x.yml"],"message":"m"}')") $(hook_run "$D" "$(call $DF '{"paths":["secrets/./key.pem"],"message":"m"}')")"
  check "H3 [$L] a '..' segment is blocked even when the result would be clean" "2 2" \
    "$(hook_run "$D" "$(call $CF '{"files":["src/../ok.ts"],"message":"m"}')") $(hook_run "$D" "$(call $DF '{"paths":["../x"],"message":"m"}')")"
  check "H3 [$L] an absolute path is blocked even when it is inside the repository" "2 2" \
    "$(hook_run "$D" "$(call $CF '{"files":["/home/runner/work/r/r/src/a.ts"],"message":"m"}')") $(hook_run "$D" "$(call $DF '{"paths":["/etc/passwd"],"message":"m"}')")"
  check "H3 [$L] an unrelated tool is not this hook's business and passes" "0 0 0" \
    "$(hook_run "$D" "$(call Read '{"file_path":".github/x.yml"}')") $(hook_run "$D" "$(call mcp__github_comment__update_claude_comment '{"body":"b"}')") $(denials "$D")"
  check "H3 [$L] unparseable, empty and non-object stdin are blocked" "2 2 2 2" \
    "$(hook_run "$D" 'not json') $(hook_run "$D" '') $(hook_run "$D" '[1,2]') $(hook_run "$D" '"x"')"
  check "H3 [$L] no tool_name, or a tool_name that is not a string, is blocked" "2 2" \
    "$(hook_run "$D" '{"tool_input":{"files":["a"]}}') $(hook_run "$D" '{"tool_name":7,"tool_input":{"files":["a"]}}')"
  check "H3 [$L] a hooked tool with a missing, empty or wrongly shaped list is blocked" "2 2 2 2 2 2" \
    "$(hook_run "$D" "$(call $CF '{"message":"m"}')") $(hook_run "$D" "$(call $CF '{"files":[],"message":"m"}')") $(hook_run "$D" "$(call $CF '{"files":"a","message":"m"}')") $(hook_run "$D" "$(call $CF '{"files":[7],"message":"m"}')") $(hook_run "$D" "$(call $DF '{"files":["a"]}')") $(hook_run "$D" '{"tool_name":"mcp__github_file_ops__commit_files"}')"
  check "H3 [$L] an empty path and a path with a NUL byte are blocked" "2 2" \
    "$(hook_run "$D" "$(call $CF '{"files":[""],"message":"m"}')") $(hook_run "$D" "$(call $CF '{"files":["a\u0000b"],"message":"m"}')")"
  check "H3 [$L] a denial line in the log is one line of JSON with no '%' in it" "2 0 1" \
    "$(hook_run "$D" "$(call $CF '{"files":["%0A::error::x/../y"],"message":"m"}')") $(grep -c '%' "$D/autofix-hook-denials.log" || true) $(jq -e '.tool == "mcp__github_file_ops__commit_files"' "$D/autofix-hook-denials.log" > /dev/null && echo 1 || echo 0)"
  # Failing closed on the policy and the matcher.
  hook_fixture "$D" "$M" "$POLICY"; rm "$D/denied_paths.txt"
  check "H3 [$L] a missing policy file blocks a clean call" 2 \
    "$(hook_run "$D" "$(call $CF '{"files":["src/a.ts"],"message":"m"}')")"
  hook_fixture "$D" "$M" "# nothing here
"
  check "H3 [$L] a policy with no patterns blocks a clean call" 2 \
    "$(hook_run "$D" "$(call $CF '{"files":["src/a.ts"],"message":"m"}')")"
  hook_fixture "$D" "$M" "$POLICY"; rm "$D/pathpolicy.py"
  check "H3 [$L] a missing matcher blocks a clean call" 2 \
    "$(hook_run "$D" "$(call $CF '{"files":["src/a.ts"],"message":"m"}')")"
  hook_fixture "$D" "$M" "$POLICY"; printf '\n# edited\n' >> "$D/pathpolicy.py"
  check "H3 [$L] a matcher that no longer has its recorded hash blocks a clean call" 2 \
    "$(hook_run "$D" "$(call $CF '{"files":["src/a.ts"],"message":"m"}')")"
}
hook_suite stub "$SCRATCH/pathpolicy.stub.py"
if [ "$HAVE_PATHSPEC" = 1 ]; then
  hook_suite real "$SCRATCH/pathpolicy.real.py"
  # What only the real matcher decides: gitignore-style globs, a directory
  # pattern and a character class.
  D="$SCRATCH/hook-real-globs"
  hook_fixture "$D" "$SCRATCH/pathpolicy.real.py" '.github/**
docs/
src/gen-[0-9].ts
**/*.pem'
  check "H3 [real] glob, directory, character-class and any-depth patterns block" "2 2 2 2" \
    "$(hook_run "$D" "$(call $CF '{"files":[".github/actions/x/action.yml"],"message":"m"}')") $(hook_run "$D" "$(call $CF '{"files":["docs/a/b.md"],"message":"m"}')") $(hook_run "$D" "$(call $DF '{"paths":["src/gen-7.ts"],"message":"m"}')") $(hook_run "$D" "$(call $CF '{"files":["a/b/c.pem"],"message":"m"}')")"
  check "H3 [real] near-miss paths pass" "0 0 0" \
    "$(hook_run "$D" "$(call $CF '{"files":["github/x.yml"],"message":"m"}')") $(hook_run "$D" "$(call $CF '{"files":["src/gen-a.ts"],"message":"m"}')") $(hook_run "$D" "$(call $CF '{"files":["docs.md"],"message":"m"}')")"
fi
# Matcher failures, with whichever matcher stand-in: any result but "none denied" blocks.
D="$SCRATCH/hook-matcher-errors"
hook_fixture "$D" "$SCRATCH/pathpolicy.error3.py" "$POLICY"
check "H3 a matcher that fails with an error exit blocks a clean call" 2 \
  "$(hook_run "$D" "$(call $CF '{"files":["src/a.ts"],"message":"m"}')")"
hook_fixture "$D" "$SCRATCH/pathpolicy.crash.py" "$POLICY"
check "H3 a matcher that exits 1 without naming a path (a crash on import) blocks a clean call" 2 \
  "$(hook_run "$D" "$(call $CF '{"files":["src/a.ts"],"message":"m"}')")"
# The hook command itself: anything but a clean exit 0 from the script is a block.
D="$SCRATCH/hook-command"
hook_fixture "$D" "$SCRATCH/pathpolicy.stub.py" "$POLICY"
OK_IN="$(call $CF '{"files":["src/a.ts"],"message":"m"}')"
check "H3 the hook command lets a clean call through" 0 "$(hook_run "$D" "$OK_IN")"
rm -f "$D/autofix-path-hook.py"
check "H3 the hook command blocks when the hook script is gone" 2 "$(hook_run "$D" "$OK_IN")"
printf 'import sys\nsys.exit(1)\n' > "$D/autofix-path-hook.py"
check "H3 the hook command turns the script's own exit 1 (an uncaught error) into a block" 2 "$(hook_run "$D" "$OK_IN")"
printf 'import sys\nsys.exit(0)\n' > "$D/autofix-path-hook.py"
check "H3 the hook command passes only on exit 0" 0 "$(hook_run "$D" "$OK_IN")"

echo "Path policy hook (generated settings)"
D="$SCRATCH/hook-settings"
hook_fixture "$D" "$SCRATCH/pathpolicy.stub.py" "$POLICY"
SETTINGS="$D/autofix-hook-settings.json"
check "H3 settings file is valid JSON with the output path recorded" "0 settings=$D/autofix-hook-settings.json" \
  "$(jq -e . "$SETTINGS" > /dev/null; echo $?) $(cat "$D/out")"
check "H3 settings keep the write-scope permission and add one PreToolUse entry with one command hook" "true 1 1 command" \
  "$(jq -r '.permissions.blockWritesOutsideWorkingDirectories' "$SETTINGS") $(jq '.hooks.PreToolUse | length' "$SETTINGS") $(jq '.hooks.PreToolUse[0].hooks | length' "$SETTINGS") $(jq -r '.hooks.PreToolUse[0].hooks[0].type' "$SETTINGS")"
check "H3 the PreToolUse matcher is exactly the two tool names, with no pattern characters" "$CF|$DF" \
  "$(jq -r '.hooks.PreToolUse[0].matcher' "$SETTINGS")"
check "H3 the hook command runs an absolute python with -P on a script and directory under RUNNER_TEMP, and ends by turning a non-zero exit into 2" "1 1" \
  "$(jq -r '.hooks.PreToolUse[0].hooks[0].command' "$SETTINGS" | cnt -E "^/[^ ]+/python[0-9.]* -P $D/autofix-path-hook\.py $D [0-9a-f]{64} $D/ws; rc=\\\$\\?; \\[ \\\$rc -eq 0 \\] \\|\\| exit 2\$") $(jq -r '.hooks.PreToolUse[0].hooks[0].timeout' "$SETTINGS" | cnt -x '30')"
check "H3 hook script, denial log and settings all exist under the temp directory" "3" \
  "$(ls "$D/autofix-path-hook.py" "$D/autofix-hook-denials.log" "$SETTINGS" | wc -l | tr -d ' ')"
# install_exit RUNNER_TEMP SCRIPT_SHA -> exit code of the install step
install_exit() {
  mkdir -p "$SCRATCH/inst"
  : > "$SCRATCH/inst/out"
  set +e
  RUNNER_TEMP="$1" GITHUB_WORKSPACE="${3-$SCRATCH/inst-ok}" SCRIPT_SHA="$2" GITHUB_OUTPUT="$SCRATCH/inst/out" bash "$SCRATCH/hook_install.fix-review-feedback.sh" > /dev/null 2>&1
  local rc=$?
  set -e
  echo "$rc"
}
SHA64="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
mkdir -p "$SCRATCH/inst-ok" "$SCRATCH/inst space"
check "H3 the install step refuses a missing hash, a short hash, a non-hex hash and an unsafe temp directory" "1 1 1 1 1 0" \
  "$(install_exit "$SCRATCH/inst-ok" '') $(install_exit "$SCRATCH/inst-ok" "${SHA64:0:63}") $(install_exit "$SCRATCH/inst-ok" "${SHA64:0:63}g") $(install_exit "$SCRATCH/inst space" "$SHA64") $(install_exit 'relative/dir' "$SHA64") $(install_exit "$SCRATCH/inst-ok" "$SHA64")"
check "H3 the install step refuses an empty, a relative and an unsafe workspace path" "1 1 1" \
  "$(install_exit "$SCRATCH/inst-ok" "$SHA64" '') $(install_exit "$SCRATCH/inst-ok" "$SHA64" 'relative/ws') $(install_exit "$SCRATCH/inst-ok" "$SHA64" "$SCRATCH/inst space")"

echo "Path policy hook (stall alarm)"
# Claude Code lets a call through when a hook times out. The script arms an
# alarm that exits 2 before it reads anything, so a stall after the interpreter
# starts is a block, not a timeout. Structural: the alarm is armed in main
# before the first stdin read, and its handler exits 2.
HOOK_PY="$SCRATCH/hook-settings/autofix-path-hook.py"
check "H3 the hook script arms a SIGALRM handler that exits 2 before it reads stdin" "1 1 1" \
  "$(awk '/signal\.alarm\(/ { a = NR } /sys\.stdin/ && !s { s = NR } END { print (a > 0 && s > 0 && a < s) ? 1 : 0 }' "$HOOK_PY") $(cnt -F 'signal.signal(signal.SIGALRM, stalled)' < "$HOOK_PY") $(awk '/^def stalled/ { on = 1 } on && /os\._exit\(2\)/ { f = 1 } END { print f + 0 }' "$HOOK_PY")"

echo "Path policy hook (blocked-writes report step)"
run_of fix-review-feedback "$REPORT_STEP" > "$SCRATCH/report.sh"
if [ -s "$SCRATCH/report.sh" ]; then
  pass "H3 the report step is a run block that can be extracted"
else
  fail "H3 the report step is a run block that can be extracted (not found)"
fi
check "H3 the report step is the same in both jobs" 0 \
  "$(run_of fix-failing-checks "$REPORT_STEP" | diff - "$SCRATCH/report.sh" | cnt '^[<>]')"
# report LOG_TEXT|missing -> "<exit code> <::error:: line count>"
report() {
  local d="$SCRATCH/report-dir" out rc
  rm -rf "$d"; mkdir -p "$d"
  if [ "$1" != missing ]; then printf '%s' "$1" > "$d/autofix-hook-denials.log"; fi
  set +e
  out=$(RUNNER_TEMP="$d" bash "$SCRATCH/report.sh" 2>&1)
  rc=$?
  set -e
  echo "$rc $(printf '%s\n' "$out" | cnt '^::error::')"
}
check "H3 report: no denial passes without an error line" "0 0" "$(report '')"
check "H3 report: one denial fails the job with exactly one error line" "1 1" \
  "$(report '{"tool": "x", "reason": "r", "paths": [".github/x"]}
')"
check "H3 report: several denials still give exactly one error line" "1 1" \
  "$(report '{"a": 1}
{"b": 2}
')"
check "H3 report: a missing denial log fails the job with one error line" "1 1" "$(report missing)"

echo
echo "Passed: $PASS  Failed: $FAIL"
[ "$FAIL" -eq 0 ]
