#!/usr/bin/env bash
# Claude Watcher — PostToolUse hook
# Fires after Write, Edit, MultiEdit.
# Appends a "change" event with a diff_summary to .claude-watch.json.
# Registered under hooks.PostToolUse in .claude/settings.json.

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
    print(inp.get('file_path', inp.get('path', '')))
except Exception:
    print('')
" 2>/dev/null || echo "")

SUMMARY=$(echo "$INPUT" | python3 -c "
import sys, json
try:
    d = json.load(sys.stdin)
    tool = d.get('tool_name', '')
    inp = d.get('tool_input', {})

    if tool == 'Write':
        content = inp.get('content', '')
        lines = len(content.splitlines())
        print(f'{lines} lines written')

    elif tool == 'Edit':
        old = inp.get('old_string', '')
        new = inp.get('new_string', '')
        removed = len(old.splitlines())
        added = len(new.splitlines())
        delta = added - removed
        sign = '+' if delta >= 0 else ''
        print(f'Edit applied ({sign}{delta} lines)')

    elif tool == 'MultiEdit':
        edits = inp.get('edits', [])
        total_delta = 0
        for edit in edits:
            old = edit.get('old_string', '')
            new = edit.get('new_string', '')
            total_delta += len(new.splitlines()) - len(old.splitlines())
        sign = '+' if total_delta >= 0 else ''
        print(f'{len(edits)} edit(s) applied ({sign}{total_delta} lines)')

    else:
        print('modified')

except Exception:
    print('modified')
" 2>/dev/null || echo "modified")

TIMESTAMP=$(date -u +"%Y-%m-%dT%H:%M:%SZ")

if [ -n "$FILE" ]; then
  TOOL_ESC=$(echo "$TOOL" | python3 -c "import sys,json; print(json.dumps(sys.stdin.read().strip()))" 2>/dev/null || echo "\"$TOOL\"")
  FILE_ESC=$(echo "$FILE" | python3 -c "import sys,json; print(json.dumps(sys.stdin.read().strip()))" 2>/dev/null || echo "\"$FILE\"")
  SUMMARY_ESC=$(echo "$SUMMARY" | python3 -c "import sys,json; print(json.dumps(sys.stdin.read().strip()))" 2>/dev/null || echo "\"modified\"")

  printf '{"type":"change","timestamp":"%s","tool":%s,"file":%s,"diff_summary":%s}\n' \
    "$TIMESTAMP" "$TOOL_ESC" "$FILE_ESC" "$SUMMARY_ESC" >> "$WATCH_FILE"
fi
