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
check "m6 both agent steps block writes outside the working directory" 2 \
  "$(nc | cnt -F "settings: '{\"permissions\":{\"blockWritesOutsideWorkingDirectories\":true}}'")"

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
# Agent mode checks github.actor on repository_dispatch too, and the dispatcher's
# GITHUB_TOKEN makes that github-actions[bot]. Without this exact value every
# failing-checks run stops before Claude starts.
check "C1 the agent step admits exactly the dispatcher's github-actions[bot] as allowed_bots" 1 \
  "$(fixer_step 'Fix failing checks' | cnt -Fx "          allowed_bots: 'github-actions[bot]'")"
check "C1 the agent step sets allowed_bots once" 1 \
  "$(fixer_step 'Fix failing checks' | cnt -E '^          allowed_bots:')"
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

echo
echo "Passed: $PASS  Failed: $FAIL"
[ "$FAIL" -eq 0 ]
