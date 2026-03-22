import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

// ── Types ────────────────────────────────────────────────────────────────────

type EventType = 'plan' | 'change' | 'session_start';

interface WatchEvent {
  type: EventType;
  timestamp: string;
  tool?: string;
  file?: string;
  reason?: string;
  diff_summary?: string;
  session_id?: string;
}

interface DepInfo {
  imports: string[];
  usedBy: string[];
}

// ── Module state ─────────────────────────────────────────────────────────────

let events: WatchEvent[] = [];
let panel: vscode.WebviewPanel | undefined;
let statusBarItem: vscode.StatusBarItem;
let cssUri: vscode.Uri | undefined;
let depCache: Map<string, DepInfo> = new Map();
let reloadDebounce: ReturnType<typeof setTimeout> | undefined;
let workspaceRoot: string = '';

// ── Activation ───────────────────────────────────────────────────────────────

export function activate(context: vscode.ExtensionContext): void {
  workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';

  // Status bar item
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBarItem.text = '$(eye) Claude';
  statusBarItem.tooltip = 'Claude Watcher — click to open panel';
  statusBarItem.command = 'claudeWatcher.openPanel';
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);

  // Command
  context.subscriptions.push(
    vscode.commands.registerCommand('claudeWatcher.openPanel', () => {
      openOrRevealPanel(context);
    })
  );

  // Watch the NDJSON file
  if (workspaceRoot) {
    const watchFile = path.join(workspaceRoot, '.claude-watch.json');

    // Initial load
    if (fs.existsSync(watchFile)) {
      reloadWatchFile(watchFile);
    }

    // fs.watch with debounce
    try {
      const watcher = fs.watch(watchFile, { persistent: false }, () => {
        scheduleReload(watchFile);
      });
      context.subscriptions.push({ dispose: () => watcher.close() });
    } catch {
      // File may not exist yet; poll via interval instead
      const interval = setInterval(() => {
        if (fs.existsSync(watchFile)) {
          reloadWatchFile(watchFile);
          refreshPanel();
          clearInterval(interval);
          try {
            const watcher = fs.watch(watchFile, { persistent: false }, () => {
              scheduleReload(watchFile);
            });
            context.subscriptions.push({ dispose: () => watcher.close() });
          } catch { /* ignore */ }
        }
      }, 2000);
      context.subscriptions.push({ dispose: () => clearInterval(interval) });
    }
  }
}

export function deactivate(): void { /* nothing */ }

// ── File watching ─────────────────────────────────────────────────────────────

function scheduleReload(watchFile: string): void {
  if (reloadDebounce) {
    clearTimeout(reloadDebounce);
  }
  reloadDebounce = setTimeout(() => {
    reloadWatchFile(watchFile);
    refreshPanel();
  }, 100);
}

function reloadWatchFile(watchFile: string): void {
  try {
    const raw = fs.readFileSync(watchFile, 'utf8');
    const lines = raw.split('\n').filter(l => l.trim().length > 0);

    const parsed: WatchEvent[] = [];
    for (const line of lines) {
      try {
        const ev = JSON.parse(line) as WatchEvent;
        parsed.push(ev);
      } catch { /* skip malformed lines */ }
    }

    // If any session_start event exists, keep only events after the last one
    let startIdx = -1;
    for (let i = parsed.length - 1; i >= 0; i--) {
      if (parsed[i].type === 'session_start') {
        startIdx = i;
        break;
      }
    }
    events = startIdx >= 0 ? parsed.slice(startIdx) : parsed;

    // Update status bar
    const changedFiles = new Set(
      events.filter(e => e.type === 'change' && e.file).map(e => e.file!)
    );
    const count = changedFiles.size;
    statusBarItem.text = count > 0 ? `$(eye) Claude [${count}]` : '$(eye) Claude';
  } catch { /* file unreadable, leave events as-is */ }
}

// ── Panel management ──────────────────────────────────────────────────────────

function openOrRevealPanel(context: vscode.ExtensionContext): void {
  if (panel) {
    panel.reveal(vscode.ViewColumn.Two);
    return;
  }

  panel = vscode.window.createWebviewPanel(
    'claudeWatcher',
    'Claude Watcher',
    vscode.ViewColumn.Two,
    {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))],
    }
  );

  const cssPath = vscode.Uri.file(path.join(context.extensionPath, 'media', 'panel.css'));
  cssUri = panel.webview.asWebviewUri(cssPath);

  panel.webview.html = generateHtml();

  panel.webview.onDidReceiveMessage((msg: { command: string; file?: string }) => {
    if (msg.command === 'openFile' && msg.file && workspaceRoot) {
      const filePath = path.isAbsolute(msg.file)
        ? msg.file
        : path.join(workspaceRoot, msg.file);
      const uri = vscode.Uri.file(filePath);
      vscode.commands.executeCommand('vscode.open', uri);
    }
  }, undefined, context.subscriptions);

  panel.onDidDispose(() => {
    panel = undefined;
    cssUri = undefined;
  }, undefined, context.subscriptions);
}

function refreshPanel(): void {
  if (panel) {
    panel.webview.html = generateHtml();
  }
}

// ── HTML generation ───────────────────────────────────────────────────────────

function generateHtml(): string {
  const watchFile = workspaceRoot
    ? path.join(workspaceRoot, '.claude-watch.json')
    : '';

  if (!watchFile || !fs.existsSync(watchFile)) {
    return wrapHtml(renderPlaceholder());
  }

  return wrapHtml(
    renderNextAction() +
    renderActiveFiles() +
    renderDependencies() +
    renderChangeLog()
  );
}

function wrapHtml(body: string): string {
  const css = cssUri ? `<link rel="stylesheet" href="${cssUri}">` : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel?.webview.cspSource ?? "'unsafe-inline'"}; script-src 'nonce-claudewatcher';">
  ${css}
  <title>Claude Watcher</title>
</head>
<body>
<div id="root">
  ${body}
</div>
<script nonce="claudewatcher">
  const vscode = acquireVsCodeApi();
  document.addEventListener('click', e => {
    const btn = e.target.closest('[data-file]');
    if (btn) {
      vscode.postMessage({ command: 'openFile', file: btn.dataset.file });
    }
  });
</script>
</body>
</html>`;
}

function renderPlaceholder(): string {
  return `<div class="placeholder">
  <p><strong>Claude Watcher</strong></p>
  <p>No <code>.claude-watch.json</code> found in workspace root.</p>
  <p>Register the hook scripts in your project's <code>.claude/settings.json</code>, then start a Claude Code session to begin watching.</p>
  <p>See <code>hooks/settings-snippet.json</code> for the hook registration snippet.</p>
</div>`;
}

// ── Section 1: Next Action ────────────────────────────────────────────────────

function renderNextAction(): string {
  // Find the last plan event
  let lastPlan: WatchEvent | undefined;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === 'plan' && events[i].file) {
      lastPlan = events[i];
      break;
    }
  }

  let content: string;
  let activeClass = '';

  if (lastPlan) {
    // Check if a change event for the same file came AFTER this plan
    const planTime = new Date(lastPlan.timestamp).getTime();
    const matched = events.some(
      e =>
        e.type === 'change' &&
        e.file === lastPlan!.file &&
        new Date(e.timestamp).getTime() >= planTime
    );

    if (!matched) {
      activeClass = ' active';
      const toolHtml = esc(lastPlan.tool ?? 'Unknown');
      const fileHtml = esc(lastPlan.file ?? '');
      const reasonHtml = lastPlan.reason ? `<div class="reason">${esc(lastPlan.reason)}</div>` : '';
      content = `<span class="tool-name">${toolHtml}</span><span class="file-path">${fileHtml}</span>${reasonHtml}`;
    } else {
      content = `<span class="idle">Idle</span>`;
    }
  } else {
    content = `<span class="idle">Idle</span>`;
  }

  return `<div class="section next-action${activeClass}">
  <div class="section-header">Next Action<span class="section-badge">${activeClass ? 'live' : '—'}</span></div>
  <div>${content}</div>
</div>`;
}

// ── Section 2: Active Files ───────────────────────────────────────────────────

function renderActiveFiles(): string {
  // Build a map: file → { status, lastTimestamp }
  const fileMap = new Map<string, { writing: boolean; ts: number }>();

  for (const ev of events) {
    if ((ev.type === 'plan' || ev.type === 'change') && ev.file) {
      const ts = new Date(ev.timestamp).getTime();
      const existing = fileMap.get(ev.file);
      if (!existing || ts > existing.ts) {
        fileMap.set(ev.file, {
          writing: ev.type === 'plan',
          ts,
        });
      }
    }
  }

  if (fileMap.size === 0) {
    return `<div class="section">
  <div class="section-header">Active Files <span class="section-badge">0</span></div>
  <div class="idle">No files touched yet</div>
</div>`;
  }

  // Sort: writing first, then by timestamp desc
  const sorted = [...fileMap.entries()].sort(([, a], [, b]) => {
    if (a.writing !== b.writing) return a.writing ? -1 : 1;
    return b.ts - a.ts;
  });

  const rows = sorted.map(([file, info]) => {
    const indicator = info.writing
      ? `<span class="dot" title="writing..."></span>`
      : `<span class="check">✓</span>`;
    const short = shortenPath(file);
    return `<div class="file-row">
      ${indicator}
      <button class="file-btn" data-file="${esc(file)}" title="${esc(file)}">${esc(short)}</button>
    </div>`;
  }).join('');

  return `<div class="section">
  <div class="section-header">Active Files <span class="section-badge">${fileMap.size}</span></div>
  <div class="file-list">${rows}</div>
</div>`;
}

// ── Section 3: Dependencies ───────────────────────────────────────────────────

function renderDependencies(): string {
  // Find the current file: writing first, else most recently changed
  let focusFile: string | undefined;

  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev.type === 'plan' && ev.file) {
      const planTime = new Date(ev.timestamp).getTime();
      const matched = events.some(
        e =>
          e.type === 'change' &&
          e.file === ev.file &&
          new Date(e.timestamp).getTime() >= planTime
      );
      if (!matched) {
        focusFile = ev.file;
        break;
      }
    }
  }
  if (!focusFile) {
    for (let i = events.length - 1; i >= 0; i--) {
      if (events[i].type === 'change' && events[i].file) {
        focusFile = events[i].file;
        break;
      }
    }
  }

  if (!focusFile) {
    return `<div class="section dep-section">
  <div class="section-header">Dependencies</div>
  <div class="idle">—</div>
</div>`;
  }

  const deps = getDepInfo(focusFile);
  const shortName = path.basename(focusFile);

  const importsHtml = deps.imports.length > 0
    ? deps.imports.map(f =>
        `<button class="dep-btn" data-file="${esc(f)}" title="${esc(f)}">${esc(path.basename(f))}</button>`
      ).join(' ')
    : `<span class="dep-none">none detected</span>`;

  const usedByHtml = deps.usedBy.length > 0
    ? deps.usedBy.map(f =>
        `<button class="dep-btn" data-file="${esc(f)}" title="${esc(f)}">${esc(path.basename(f))}</button>`
      ).join(' ')
    : `<span class="dep-none">none detected</span>`;

  return `<div class="section dep-section">
  <div class="section-header">Dependencies</div>
  <div class="dep-filename">${esc(shortName)}</div>
  <div class="dep-row">
    <span class="dep-label">imports →</span>
    <div class="dep-files">${importsHtml}</div>
  </div>
  <div class="dep-row">
    <span class="dep-label">used by ←</span>
    <div class="dep-files">${usedByHtml}</div>
  </div>
</div>`;
}

// ── Section 4: Change Log ─────────────────────────────────────────────────────

function renderChangeLog(): string {
  const changes = events
    .filter(e => e.type === 'change' && e.file)
    .slice()
    .reverse()
    .slice(0, 50);

  if (changes.length === 0) {
    return `<div class="section changelog-section">
  <div class="section-header">Change Log</div>
  <div class="changelog"><div class="idle">No changes yet</div></div>
</div>`;
  }

  const entries = changes.map(ev => {
    const time = formatTime(ev.timestamp);
    const tool = esc(ev.tool ?? '?');
    const file = esc(shortenPath(ev.file ?? ''));
    const fullFile = esc(ev.file ?? '');
    const summary = ev.diff_summary ? `<div class="log-summary">${esc(ev.diff_summary)}</div>` : '';
    return `<div class="log-entry">
      <div class="log-header">
        <span class="log-time">${time}</span>
        <span class="log-tool">${tool}</span>
        <button class="log-file file-btn" data-file="${fullFile}" title="${fullFile}">${file}</button>
      </div>
      ${summary}
    </div>`;
  }).join('');

  return `<div class="section changelog-section">
  <div class="section-header">Change Log</div>
  <div class="changelog">${entries}</div>
</div>`;
}

// ── Dependency analysis ───────────────────────────────────────────────────────

function getDepInfo(relFile: string): DepInfo {
  const cached = depCache.get(relFile);
  if (cached) return cached;

  const info = analyzeDependencies(relFile);
  depCache.set(relFile, info);

  // Refresh cache async for usedBy (expensive) so next render is populated
  refreshUsedBy(relFile, info);

  return info;
}

function analyzeDependencies(relFile: string): DepInfo {
  if (!workspaceRoot) return { imports: [], usedBy: [] };

  const absFile = path.isAbsolute(relFile)
    ? relFile
    : path.join(workspaceRoot, relFile);

  if (!fs.existsSync(absFile)) return { imports: [], usedBy: [] };

  let content: string;
  try {
    content = fs.readFileSync(absFile, 'utf8');
  } catch {
    return { imports: [], usedBy: [] };
  }

  const ext = path.extname(absFile).toLowerCase();
  const imports: string[] = [];

  if (ext === '.php') {
    // use Foo\Bar, require 'file.php', include "file.php"
    const re = /(?:use|require_once|require|include_once|include)\s+['"]?([^'";\s\\]+(?:\.php)?)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      const candidate = resolveCandidate(m[1], absFile, ['.php']);
      if (candidate) imports.push(candidate);
    }
  } else if (['.js', '.ts', '.jsx', '.tsx', '.mjs', '.cjs'].includes(ext)) {
    // import ... from '...', require('...')
    const re = /(?:import\s+(?:.*?\s+from\s+)?['"]([^'"]+)['"]|require\s*\(\s*['"]([^'"]+)['"]\s*\))/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      const raw = m[1] ?? m[2];
      if (!raw || raw.startsWith('@') === false && !raw.startsWith('.')) continue; // skip node builtins
      const candidate = resolveCandidate(raw, absFile, ['.ts', '.tsx', '.js', '.jsx', '.mjs']);
      if (candidate) imports.push(candidate);
    }
  } else if (ext === '.cs') {
    // using Namespace.Class;
    const re = /using\s+([\w.]+)\s*;/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      // Try to find a matching .cs file by last segment
      const parts = m[1].split('.');
      const candidate = findFileByName(parts[parts.length - 1], '.cs');
      if (candidate) imports.push(candidate);
    }
  }

  // usedBy: synchronous scan — potentially slow, limited to already-cached results
  const usedBy = depCache.get(relFile)?.usedBy ?? [];

  return { imports: [...new Set(imports)], usedBy };
}

function resolveCandidate(raw: string, fromFile: string, exts: string[]): string | null {
  if (!workspaceRoot) return null;

  // Ignore node_modules / vendor
  if (raw.includes('node_modules') || raw.includes('vendor/')) return null;

  const dir = path.dirname(fromFile);
  const candidates: string[] = [];

  if (raw.startsWith('.')) {
    const base = path.resolve(dir, raw);
    candidates.push(base);
    for (const ext of exts) {
      candidates.push(base + ext);
      candidates.push(path.join(base, 'index' + ext));
    }
  } else {
    // Try workspace root relative
    const base = path.join(workspaceRoot, raw);
    candidates.push(base);
    for (const ext of exts) {
      candidates.push(base + ext);
    }
  }

  for (const c of candidates) {
    if (fs.existsSync(c)) {
      // Return relative path
      return path.relative(workspaceRoot, c);
    }
  }
  return null;
}

function findFileByName(name: string, ext: string): string | null {
  if (!workspaceRoot) return null;
  try {
    const found = scanDir(workspaceRoot, name + ext, ['node_modules', 'vendor', 'bin', 'obj']);
    return found ? path.relative(workspaceRoot, found) : null;
  } catch {
    return null;
  }
}

function scanDir(dir: string, target: string, skip: string[]): string | null {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) {
    if (skip.includes(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const found = scanDir(full, target, skip);
      if (found) return found;
    } else if (e.name === target) {
      return full;
    }
  }
  return null;
}

function refreshUsedBy(relFile: string, info: DepInfo): void {
  if (!workspaceRoot) return;
  const basename = path.basename(relFile, path.extname(relFile));

  vscode.workspace.findFiles('**/*', '{**/node_modules/**,**/vendor/**}', 200).then(uris => {
    const usedBy: string[] = [];
    for (const uri of uris) {
      if (uri.fsPath === path.join(workspaceRoot, relFile)) continue;
      try {
        const content = fs.readFileSync(uri.fsPath, 'utf8');
        if (content.includes(basename)) {
          usedBy.push(path.relative(workspaceRoot, uri.fsPath));
        }
      } catch { /* ignore */ }
    }
    const updated: DepInfo = { imports: info.imports, usedBy: [...new Set(usedBy)] };
    depCache.set(relFile, updated);
    refreshPanel();
  });
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    const h = String(d.getHours()).padStart(2, '0');
    const m = String(d.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  } catch {
    return '??:??';
  }
}

function shortenPath(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/');
  if (parts.length <= 2) return p;
  // Show last 2 segments
  return '…/' + parts.slice(-2).join('/');
}
