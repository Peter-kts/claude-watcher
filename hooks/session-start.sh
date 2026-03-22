#!/usr/bin/env bash
# Claude Watcher — SessionStart hook
# Truncates .claude-watch.json and writes a fresh session_start event.
# Registered under hooks.SessionStart in .claude/settings.json.

WATCH_FILE="${CLAUDE_WATCH_FILE:-.claude-watch.json}"

INPUT=$(cat)

SESSION_ID=$(echo "$INPUT" | python3 -c "
import sys, json
try:
    d = json.load(sys.stdin)
    print(d.get('session_id', ''))
except Exception:
    print('')
" 2>/dev/null || echo "")

TIMESTAMP=$(date -u +"%Y-%m-%dT%H:%M:%SZ")

# Truncate the file (fresh log each session)
printf '' > "$WATCH_FILE"

# Write the session_start event
printf '{"type":"session_start","timestamp":"%s","session_id":"%s"}\n' \
  "$TIMESTAMP" "$SESSION_ID" >> "$WATCH_FILE"
