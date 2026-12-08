#!/usr/bin/env bash
set -euo pipefail
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"
mkdir -p account .claude/skills/internal-checklist
cat > .claude/skills/internal-checklist/SKILL.md <<'EOF'
---
name: internal-checklist
description: Reviews an example for clarity.
user-invocable: false
---
Identify one point of confusion.
EOF
export CLAUDE_CONFIG_DIR="$scratch/account"
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
export ANTHROPIC_BASE_URL="${REPRO_DENY_ENDPOINT:-http://127.0.0.1:1}"
export ANTHROPIC_API_KEY=local-fixture-not-a-credential
unset CLAUDECODE CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_AUTH_TOKEN
claude --version
claude --print --verbose --output-format stream-json --setting-sources project \
  '/internal-checklist Please review internal-checklist, then answer in one word.' > response.ndjson
jq -cs 'map(select(.type == "system" and .subtype == "init" or .type == "result")) | map(if .type == "system" then {type,subtype,offered_as_slash_command:(.slash_commands | index("internal-checklist") != null)} else {type,subtype,is_error,num_turns,duration_api_ms,result} end)' response.ndjson
jq -cs -e 'any(.[]; .type == "result" and .subtype == "success" and .num_turns == 0 and .duration_api_ms == 0 and (.result | contains("This skill can only be invoked by Claude")))' response.ndjson >/dev/null
find account/projects -name '*.jsonl' -exec jq -cr 'select(.type == "user" and (.message.content | type == "string")) | .message.content | select(test("internal-checklist"))' {} +
