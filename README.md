# Claude Watcher

A VS Code extension that gives you a live mission-control dashboard showing what Claude Code is doing to your codebase in real time.

## How it works

Two parts communicate via a local file:

**Claude Code hooks** (shell scripts) fire before and after every file write/edit and append a JSON event to `.claude-watch.json` in your project root.

**The VS Code extension** watches that file and renders a live panel with 4 sections:

| Section | What it shows |
|---|---|
| **Next Action** | The file Claude is *about* to write — highlighted amber while pending, clears when done |
| **Active Files** | Every file touched this session — pulsing dot while writing, checkmark when done. Click any file to open it. |
| **Dependencies** | Imports and usages for the currently active file (PHP / JS / TS / C#) |
| **Change Log** | Scrollable history of every change with timestamps and a line-count summary |

Communication is one-directional: hooks write → extension reads. No server, no network, no IPC.

---

## Project structure

```
claude-watcher/       VS Code extension (TypeScript)
  src/extension.ts    All extension logic
  media/panel.css     WebView styles (uses VS Code theme variables)
  package.json
  tsconfig.json

hooks/                Claude Code hook scripts (bash)
  pre-tool-use.sh     Fires before Write/Edit/MultiEdit → writes "plan" event
  post-tool-use.sh    Fires after  Write/Edit/MultiEdit → writes "change" event
  session-start.sh    Fires on session start → truncates log, writes "session_start" event
  settings-snippet.json  Paste this into your project's .claude/settings.json
```

---

## Setup

### 1. Install dependencies and compile

```bash
cd claude-watcher
npm install
npm run compile
```

### 2. Load the extension in VS Code / Cursor

Open the `claude-watcher/` folder in VS Code or Cursor, then press **F5**. This opens an Extension Development Host window with the extension loaded.

> For permanent use, run `vsce package` to build a `.vsix` and install it via *Extensions: Install from VSIX*.

### 3. Register the hooks

In **each project you want to watch**, add the hooks to `.claude/settings.json`.

Copy the contents of `hooks/settings-snippet.json` and replace the placeholder paths with the absolute path to the hooks folder on your machine:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write|Edit|MultiEdit",
        "hooks": [{ "type": "command", "command": "/absolute/path/to/hooks/pre-tool-use.sh" }]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Write|Edit|MultiEdit",
        "hooks": [{ "type": "command", "command": "/absolute/path/to/hooks/post-tool-use.sh" }]
      }
    ],
    "SessionStart": [
      {
        "hooks": [{ "type": "command", "command": "/absolute/path/to/hooks/session-start.sh" }]
      }
    ]
  }
}
```

Make the scripts executable:

```bash
chmod +x hooks/*.sh
```

### 4. Open the panel

In the Extension Development Host window:
- Open a project folder that has the hooks registered
- `Ctrl+Shift+P` → **Claude Watcher: Open Panel**
- Or click the `👁 Claude` item in the status bar

### 5. Start a Claude Code session

Run Claude Code in your project as normal. The panel updates automatically as Claude reads and writes files.

---

## The watch file format

`.claude-watch.json` is a newline-delimited JSON (NDJSON) file — one JSON object per line:

```json
{"type":"session_start","timestamp":"2026-03-22T12:00:00Z","session_id":"abc123"}
{"type":"plan","timestamp":"2026-03-22T12:00:01Z","tool":"Write","file":"src/foo.ts","reason":""}
{"type":"change","timestamp":"2026-03-22T12:00:02Z","tool":"Write","file":"src/foo.ts","diff_summary":"42 lines written"}
```

A `session_start` event truncates the log — the extension shows only the current session. The file itself is gitignored.

---

## Testing without Claude Code

You can test the panel by manually appending events to `.claude-watch.json` in your open workspace folder. The panel refreshes within ~200ms of any file change.

```bash
# Simulate Claude about to write a file
echo '{"type":"plan","timestamp":"'$(date -u +%Y-%m-%dT%H:%M:%SZ)'","tool":"Write","file":"src/test.ts","reason":""}' >> .claude-watch.json

# Simulate the write completing
echo '{"type":"change","timestamp":"'$(date -u +%Y-%m-%dT%H:%M:%SZ)'","tool":"Write","file":"src/test.ts","diff_summary":"42 lines written"}' >> .claude-watch.json
```

---

## Notes

- **`reason` field** is blank in v1 — Claude's reasoning isn't available in the tool input that hooks receive.
- **Dependency analysis** is regex-based (no AST). Supports PHP `use`/`require`/`include`, JS/TS `import`/`require`, and C# `using`. The `used by` list is populated asynchronously on first view.
- **Windows**: `fs.watch` is debounced at 100ms to handle rapid successive writes.
- The hooks require `python3` to be on `PATH` for JSON parsing.
