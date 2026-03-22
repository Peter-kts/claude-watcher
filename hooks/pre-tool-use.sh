#!/usr/bin/env bash
# Claude Watcher — PreToolUse hook
# Fires before Write, Edit, MultiEdit.
# Appends a "plan" event to .claude-watch.json.
# Registered under hooks.PreToolUse in .claude/settings.json.

WATCH_FILE="${CLAUDE_WATCH_FILE:-.claude-watch.json}"

INPUT=$(cat)

TOOL=$(echo "$INPUT" | python3 -c "
import sys, json
try:
    d = json.load(sys.stdin)
    print(d.get('tool_name', ''))
except Exception:
    print('')
" 2>/dev/null || echo "")

FILE=$(echo "$INPUT" | python3 -c "
import sys, json
try:
    d = json.load(sys.stdin)
    inp = d.get('tool_input', {})
    # Write uses 'file_path'; Edit/MultiEdit use 'file_path' or 'path'
    print(inp.get('file_path', inp.get('path', '')))
except Exception:
    print('')
" 2>/dev/null || echo "")

TIMESTAMP=$(date -u +"%Y-%m-%dT%H:%M:%SZ")

if [ -n "$FILE" ]; then
  # Escape tool and file for JSON (replace backslashes and double-quotes)
  TOOL_ESC=$(echo "$TOOL" | python3 -c "import sys,json; print(json.dumps(sys.stdin.read().strip()))" 2>/dev/null || echo "\"$TOOL\"")
  FILE_ESC=$(echo "$FILE" | python3 -c "import sys,json; print(json.dumps(sys.stdin.read().strip()))" 2>/dev/null || echo "\"$FILE\"")

  printf '{"type":"plan","timestamp":"%s","tool":%s,"file":%s,"reason":""}\n' \
    "$TIMESTAMP" "$TOOL_ESC" "$FILE_ESC" >> "$WATCH_FILE"
fi
