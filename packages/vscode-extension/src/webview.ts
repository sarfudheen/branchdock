import type { DashboardState, LogView, ServiceView, WorktreeView } from './model.js';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function actionButton(
  label: string,
  action: string,
  view: WorktreeView,
  serviceName?: string,
): string {
  const serviceAttribute =
    serviceName === undefined ? '' : ` data-service-name="${escapeHtml(serviceName)}"`;
  return `<button type="button" data-action="${escapeHtml(action)}" data-worktree-path="${escapeHtml(view.path)}"${serviceAttribute}>${escapeHtml(label)}</button>`;
}

function renderService(view: WorktreeView, service: ServiceView): string {
  const urls =
    service.urls.length === 0
      ? ''
      : service.urls.map((url) => `<code>${escapeHtml(url)}</code>`).join(' ');
  const actions = [
    service.urls.length > 0 ? actionButton('Open', 'open', view, service.name) : '',
    actionButton('Logs', 'logs', view, service.name),
  ]
    .filter((part) => part.length > 0)
    .join(' ');
  return `<tr><td>${escapeHtml(service.name)}</td><td>${escapeHtml(service.runtime)}</td><td>${escapeHtml(
    service.health,
  )}</td><td>${service.port === null ? '—' : String(service.port)}</td><td>${urls}</td><td>${actions}</td></tr>`;
}

function renderWorktree(view: WorktreeView): string {
  const badges = [
    `<span class="badge">${escapeHtml(view.preparationStatus)}</span>`,
    view.dependencyStrategy === null
      ? ''
      : `<span class="badge">${escapeHtml(view.dependencyStrategy)}</span>`,
    `<span class="badge">${view.runningCount}/${view.serviceCount} running</span>`,
    view.stale ? '<span class="badge warn">stale</span>' : '',
    view.isPrunable ? '<span class="badge warn">prunable</span>' : '',
  ]
    .filter((part) => part.length > 0)
    .join(' ');
  const error = view.statusError ?? view.lastError;
  const rationale =
    view.dependencyRationale === null
      ? ''
      : `<p class="meta">${escapeHtml(view.dependencyRationale)}</p>`;
  const services =
    view.services.length === 0
      ? '<p class="empty">No services defined.</p>'
      : `<table>
<tr><th>Service</th><th>State</th><th>Health</th><th>Port</th><th>URL</th><th>Actions</th></tr>
${view.services.map((service) => renderService(view, service)).join('\n')}
</table>`;
  const actions = [
    actionButton('Prepare', 'prepare', view),
    actionButton('Prepare & Start', 'prepareAndStart', view),
    actionButton('Start', 'start', view),
    actionButton('Stop', 'stop', view),
    actionButton('Restart', 'restart', view),
  ].join(' ');
  return `<section class="card" data-worktree-path="${escapeHtml(view.path)}">
<header>
<h2>${escapeHtml(view.branch ?? view.path)}</h2>
${view.isMain ? '<span class="badge">main</span>' : ''}
${badges}
</header>
<p class="path">${escapeHtml(view.path)}</p>
${rationale}
${error === null ? '' : `<p class="error">${escapeHtml(error)}</p>`}
<div class="actions">${actions}</div>
${services}
</section>`;
}

function renderLogView(logView: LogView | null): string {
  if (logView === null) {
    return `<section id="log-panel" class="panel" hidden>
<h2 id="log-title"></h2>
<pre id="log-content"></pre>
</section>`;
  }
  const content =
    logView.error ??
    (logView.text.length > 0 ? logView.text : '(no log output yet)');
  return `<section id="log-panel" class="panel">
<h2 id="log-title">Logs: ${escapeHtml(logView.serviceName)} (${escapeHtml(logView.worktreePath)})</h2>
<pre id="log-content">${escapeHtml(content)}</pre>
</section>`;
}

const STYLES = `
body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 0 16px 24px; }
header { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
h1 { font-size: 1.4em; }
h2 { font-size: 1.1em; margin: 0; }
.card, .panel { border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 12px; margin: 12px 0; }
.path, .meta { opacity: 0.8; margin: 4px 0; font-size: 0.95em; }
.badge { display: inline-block; padding: 1px 6px; border-radius: 10px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); font-size: 0.85em; }
.badge.warn { background: var(--vscode-inputValidation-warningBackground); }
.error { color: var(--vscode-errorForeground); white-space: pre-wrap; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 4px 10px; border-radius: 3px; cursor: pointer; }
button:hover { background: var(--vscode-button-hoverBackground); }
table { border-collapse: collapse; width: 100%; margin-top: 8px; }
th, td { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--vscode-panel-border); vertical-align: top; }
pre { white-space: pre-wrap; word-break: break-word; max-height: 320px; overflow: auto; padding: 8px; background: var(--vscode-textCodeBlock-background); }
code { font-family: var(--vscode-editor-font-family); }
.empty { opacity: 0.8; }
`;

const SCRIPT = `
(function () {
  const api = acquireVsCodeApi();
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('button[data-action]') : null;
    if (!target) { return; }
    event.preventDefault();
    api.postMessage({
      type: 'action',
      action: target.dataset.action,
      worktreePath: target.dataset.worktreePath,
      serviceName: target.dataset.serviceName,
    });
  });
  window.addEventListener('message', (event) => {
    const message = event.data;
    if (message === null || typeof message !== 'object') { return; }
    const panel = document.getElementById('log-panel');
    const title = document.getElementById('log-title');
    const content = document.getElementById('log-content');
    if (!panel || !title || !content) { return; }
    if (message.type === 'logs') {
      panel.hidden = false;
      title.textContent = 'Logs: ' + message.serviceName + ' (' + message.worktreePath + ')';
      content.textContent = message.logs.length > 0 ? message.logs : '(no log output yet)';
      content.scrollTop = content.scrollHeight;
    } else if (message.type === 'logs-error') {
      panel.hidden = false;
      title.textContent = 'Logs: ' + message.serviceName;
      content.textContent = message.message;
    }
  });
})();
`;

export interface WebviewRenderOptions {
  nonce: string;
  cspSource: string;
}

export function renderDashboardHtml(
  state: DashboardState,
  options: WebviewRenderOptions,
  logView: LogView | null = null,
): string {
  const nonce = escapeHtml(options.nonce);
  const csp = escapeHtml(
    `default-src 'none'; style-src ${options.cspSource} 'unsafe-inline'; script-src 'nonce-${options.nonce}';`,
  );
  const cards =
    state.worktrees.length === 0
      ? '<p class="empty">No worktrees found. Run "Discover Worktrees" after opening a Git repository folder.</p>'
      : state.worktrees.map((view) => renderWorktree(view)).join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Worktree Dashboard</title>
<style>${STYLES}</style>
</head>
<body>
<h1>Worktree Environment Manager</h1>
<div class="actions">
<button type="button" data-action="refresh">Refresh</button>
<button type="button" data-action="clean">Clean Stale Environments</button>
</div>
${cards}
${renderLogView(logView)}
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>
`;
}
