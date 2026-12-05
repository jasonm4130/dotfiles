#!/bin/bash
# PreToolUse hook for Bash: refuses commands that use `jobs -p`.
# The Bash tool's shell is non-interactive, where `jobs -p` is always empty,
# so `kill $(jobs -p)` kills nothing and the background jobs outlive the call
# (eight `yes` burners ran for a week this way). agent-reaper cleans up after
# the fact; this stops the pattern at the source.
cmd=$(/usr/bin/jq -r '.tool_input.command // empty' 2>/dev/null)
if [[ $cmd =~ (^|[^[:alnum:]_])jobs[[:space:]]+-[[:alpha:]]*p ]]; then
  /usr/bin/jq -n --arg r 'Blocked: `jobs -p` is always empty in this non-interactive shell, so `kill $(jobs -p)` kills nothing and the background jobs leak. Record each PID instead: `pids=(); cmd & pids+=($!); ...; kill "${pids[@]}"`. If you only mention `jobs -p` in text, rephrase it.' \
    '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $r}}'
fi
exit 0
