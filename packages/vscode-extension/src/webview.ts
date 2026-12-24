import {
  groupServices,
  type DashboardState,
  type LogView,
  type ServiceGroupingMode,
  type ServiceView,
  type SetupWizardState,
  type WorktreeView,
} from './model.js';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ICONS = {
  play: '<svg class="ico" viewBox="0 0 16 16" fill="currentColor"><path d="M4.5 3.2v9.6l8-4.8-8-4.8z"/></svg>',
  stop: '<svg class="ico" viewBox="0 0 16 16" fill="currentColor"><rect x="3.5" y="3.5" width="9" height="9" rx="1.5"/></svg>',
  restart: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M13 8a5 5 0 1 1-1.3-3.4"/><path d="M13 2.5v2.8h-2.8"/></svg>',
  terminal: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M5 6.5 7 8.5 5 10.5M8.5 10.5H11"/></svg>',
  logs: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 4h10M3 8h7M3 12h9"/></svg>',
  wand: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 13.5 10 6M9 3.5l1-1.5 1 1.5 1.5 1-1.5 1-1 1.5-1-1.5-1.5-1z"/></svg>',
  edit: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5a1.5 1.5 0 0 1 2 2l-7.5 7.5-3 .8.8-3 7.7-7.3z"/></svg>',
  copy: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.8A1.3 1.3 0 0 0 9.2 2.5H3.8A1.3 1.3 0 0 0 2.5 3.8v5.4a1.3 1.3 0 0 0 1.3 1.3h1.7"/></svg>',
  plus: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 3.5v9M3.5 8h9"/></svg>',
  refresh: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M13.2 8a5.2 5.2 0 1 1-1.4-3.5M13.5 2.8v2.7h-2.7"/></svg>',
  trash: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M3 4.5h10M6 4.5V3h4v1.5M5 4.5v8a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-8"/></svg>',
  sliders: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2.5 4.5h11M2.5 11.5h11"/><circle cx="5.5" cy="4.5" r="1.5" fill="var(--vscode-editor-background)"/><circle cx="10.5" cy="11.5" r="1.5" fill="var(--vscode-editor-background)"/></svg>',
  file: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 2.5h5.5L13 6v7.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z"/><path d="M9.5 2.5V6H13"/></svg>',
  external: '<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/></svg>',
} as const;

type IconName = keyof typeof ICONS;
type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'link' | 'star' | 'icon';

function actionButton(
  label: string,
  action: string,
  worktreePath: string | undefined,
  options: {
    serviceName?: string;
    serviceNames?: readonly string[];
    textToCopy?: string;
    variant?: ButtonVariant;
    size?: 'sm' | 'md';
    active?: boolean;
    icon?: IconName;
    title?: string;
  } = {},
): string {
  const variant = options.variant ?? 'secondary';
  const sizeClass = options.size === 'sm' ? ' btn-sm' : '';
  const activeClass = options.active ? ' is-active' : '';
  const pathAttr =
    worktreePath === undefined ? '' : ` data-worktree-path="${escapeHtml(worktreePath)}"`;
  const serviceAttr =
    options.serviceName === undefined
      ? ''
      : ` data-service-name="${escapeHtml(options.serviceName)}"`;
  const namesAttr =
    options.serviceNames === undefined || options.serviceNames.length === 0
      ? ''
      : ` data-service-names="${escapeHtml(options.serviceNames.join(','))}"`;
  const copyAttr =
    options.textToCopy === undefined ? '' : ` data-text="${escapeHtml(options.textToCopy)}"`;
  const titleAttr = options.title === undefined ? '' : ` title="${escapeHtml(options.title)}"`;
  const iconHtml = options.icon === undefined ? '' : ICONS[options.icon];
  const labelHtml = label.length === 0 ? '' : `<span>${escapeHtml(label)}</span>`;
  return `<button type="button" class="btn btn-${variant}${sizeClass}${activeClass}" data-action="${escapeHtml(action)}"${pathAttr}${serviceAttr}${namesAttr}${copyAttr}${titleAttr}>${iconHtml}${labelHtml}</button>`;
}

function serviceStatusPill(service: ServiceView): string {
  if (service.runtime === 'running') {
    if (service.healthy) {
      return '<span class="status status-ok"><span class="dot pulse"></span>running · healthy</span>';
    }
    return `<span class="status status-warn"><span class="dot pulse"></span>running · ${escapeHtml(service.health)}</span>`;
  }
  if (service.runtime === 'failed') {
    return '<span class="status status-err"><span class="dot"></span>failed</span>';
  }
  if (service.runtime === 'starting' || service.runtime === 'stopping') {
    return `<span class="status status-warn"><span class="dot pulse"></span>${escapeHtml(service.runtime)}</span>`;
  }
  return `<span class="status status-muted"><span class="dot"></span>${escapeHtml(service.runtime)}</span>`;
}

function renderEndpoint(view: WorktreeView, service: ServiceView): string {
  const firstUrl = service.urls[0];
  if (service.runtime === 'running' && firstUrl !== undefined) {
    return `<div class="endpoint-wrap">${actionButton(firstUrl, 'open', view.path, {
      serviceName: service.name,
      variant: 'link',
      icon: 'external',
      title: `Open ${firstUrl} in browser`,
    })}${actionButton('', 'copyText', view.path, {
      textToCopy: firstUrl,
      variant: 'icon',
      size: 'sm',
      icon: 'copy',
      title: `Copy ${firstUrl}`,
    })}</div>`;
  }
  if (service.port !== null) {
    return `<span class="port-chip" title="Env ${escapeHtml(service.portVariable)}">:${service.port}</span>`;
  }
  return '<span class="muted">—</span>';
}

function renderServiceRow(
  view: WorktreeView,
  service: ServiceView,
  pinnedSet: ReadonlySet<string>,
): string {
  const isPinned = pinnedSet.has(service.name);
  const isActive = service.runtime === 'running' || service.runtime === 'starting';
  const pinBtn = actionButton(isPinned ? '★' : '☆', 'togglePin', view.path, {
    serviceName: service.name,
    variant: 'star',
    size: 'sm',
    active: isPinned,
    title: isPinned ? 'Remove from My Stack' : 'Pin to My Stack',
  });
  const editBtn = actionButton('', 'editCommand', view.path, {
    serviceName: service.name,
    variant: 'icon',
    size: 'sm',
    icon: 'edit',
    title: 'Edit command',
  });
  const copyCmdBtn = actionButton('', 'copyText', view.path, {
    textToCopy: service.command,
    variant: 'icon',
    size: 'sm',
    icon: 'copy',
    title: 'Copy command',
  });
  const removeBtn = actionButton('', 'removeService', view.path, {
    serviceName: service.name,
    variant: 'icon',
    size: 'sm',
    icon: 'trash',
    title: `Remove ${service.name} from shared config`,
  });
  const primary = isActive
    ? actionButton('Stop', 'stop', view.path, {
        serviceName: service.name,
        variant: 'danger',
        size: 'sm',
        icon: 'stop',
      })
    : actionButton('Start', 'start', view.path, {
        serviceName: service.name,
        variant: 'primary',
        size: 'sm',
        icon: 'play',
      });
  const terminal = actionButton('Terminal', 'openTerminal', view.path, {
    serviceName: service.name,
    variant: 'secondary',
    size: 'sm',
    icon: 'terminal',
    title: 'Follow live output in VS Code Terminal',
  });
  const logs = actionButton('Logs', 'logs', view.path, {
    serviceName: service.name,
    variant: 'ghost',
    size: 'sm',
    icon: 'logs',
    title: 'Inspect log tail below',
  });
  const dirTag =
    service.directory === '.'
      ? ''
      : `<span class="chip-dir">${escapeHtml(service.directory)}</span>`;
  const depTags = service.dependsOn
    .map((dep) => `<span class="chip-dep">needs ${escapeHtml(dep)}</span>`)
    .join('');
  const errorBox =
    service.lastError === null
      ? ''
      : `<div class="inline-error">${escapeHtml(service.lastError)}</div>`;

  const stateClass =
    service.runtime === 'running'
      ? 'is-running'
      : service.runtime === 'failed'
        ? 'is-failed'
        : 'is-idle';
  const searchAttr = escapeHtml(
    `${service.name} ${service.directory} ${service.command} ${service.group ?? ''}`.toLowerCase(),
  );

  return `<div class="svc-card ${stateClass}" data-svc-search="${searchAttr}" data-svc-runtime="${escapeHtml(service.runtime)}" data-svc-pinned="${isPinned ? '1' : '0'}">
<div class="svc-row">
  <div class="svc-main">
    ${pinBtn}
    <div class="svc-meta">
      <div class="svc-title">
        <span class="svc-name">${escapeHtml(service.name)}</span>
        ${dirTag}
        ${depTags}
      </div>
      <div class="svc-cmd"><code>${escapeHtml(service.command)}</code>${copyCmdBtn}${editBtn}${removeBtn}</div>
    </div>
  </div>
  <div class="svc-state">
    ${serviceStatusPill(service)}
    ${renderEndpoint(view, service)}
  </div>
  <div class="svc-actions">${primary}${terminal}${logs}</div>
</div>
${errorBox}
</div>`;
}

function renderOnboardingCard(view: WorktreeView): string {
  const isReady = view.preparationStatus === 'ready';
  const hasServices = view.services.length > 0;
  const isRunning = view.runningCount > 0;
  return `<section class="setup-guide">
<div class="setup-guide-head">
  <div>
    <h3>Interactive Setup Guide — ${escapeHtml(view.branch ?? view.path)}</h3>
    <p class="muted-sm">Configure once in shared <code>.git/branchdock/config.json</code> (works across all worktrees, invisible to Git).</p>
  </div>
  ${actionButton('Launch Setup Wizard', 'setupWizard', view.path, { variant: 'primary', icon: 'wand' })}
</div>
<div class="setup-steps">
  <div class="setup-step ${hasServices ? 'step-done' : ''}">
    <span class="step-num">${hasServices ? '✓' : '1'}</span>
    <div class="step-body"><strong>Scan &amp; Pick Services</strong><span>Choose only the scripts you actually run instead of launching all monorepo scripts.</span></div>
    ${actionButton('Pick Services', 'setupWizard', view.path, { variant: 'secondary', size: 'sm', icon: 'wand' })}
  </div>
  <div class="setup-step ${isReady ? 'step-done' : ''}">
    <span class="step-num">${isReady ? '✓' : '2'}</span>
    <div class="step-body"><strong>Link Dependencies &amp; Ports</strong><span>Prepares <code>node_modules</code>, allocates unique ports per branch, and writes <code>.env.worktree.local</code>.</span></div>
    ${actionButton('Prepare Now', 'prepare', view.path, { variant: 'secondary', size: 'sm', icon: 'sliders' })}
  </div>
  <div class="setup-step ${isRunning ? 'step-done' : ''}">
    <span class="step-num">${isRunning ? '✓' : '3'}</span>
    <div class="step-body"><strong>Start &amp; Stream Built-in Logs</strong><span>Launches selected services silently with live output inside VS Code's Terminal.</span></div>
    ${actionButton('Setup & Start', 'prepareAndStart', view.path, { variant: 'primary', size: 'sm', icon: 'play' })}
  </div>
</div>
</section>`;
}

function renderServicesTab(
  view: WorktreeView,
  groupingMode: ServiceGroupingMode,
  pinnedSet: ReadonlySet<string>,
): string {
  const groupingLabel = groupingMode === 'none' ? 'Flat View' : 'Grouped';
  const failedCount = view.services.filter((svc) => svc.runtime === 'failed').length;
  const pinnedCount = view.services.filter((svc) => pinnedSet.has(svc.name)).length;

  const controlsBar = `<div class="svc-toolbar">
  <div class="svc-search-wrap">
    <input id="svc-filter" type="search" placeholder="Filter services or commands..." />
  </div>
  <div class="filter-pills">
    <button type="button" class="fpill is-active" data-svc-filter="all">All (${view.serviceCount})</button>
    <button type="button" class="fpill" data-svc-filter="pinned">★ Stack (${pinnedCount})</button>
    <button type="button" class="fpill" data-svc-filter="running">● Running (${view.runningCount})</button>
    ${failedCount > 0 ? `<button type="button" class="fpill fpill-err" data-svc-filter="failed">Failed (${failedCount})</button>` : ''}
  </div>
  <div class="svc-toolbar-right">
    <button type="button" class="btn btn-secondary btn-sm" id="toggle-add-svc">${ICONS.plus}<span>Add Service</span></button>
    ${actionButton(groupingLabel, 'toggleGrouping', undefined, { variant: 'ghost', size: 'sm', icon: 'sliders' })}
  </div>
</div>
<form id="add-svc-form" class="add-svc-form" hidden data-worktree-path="${escapeHtml(view.path)}">
  <div class="add-svc-grid">
    <input id="add-name" type="text" placeholder="Name (e.g. api)" required />
    <input id="add-dir" type="text" placeholder="Folder (e.g. backend or .)" value="." />
    <input id="add-cmd" type="text" placeholder="Command (e.g. npm run dev)" required />
    <input id="add-port" type="text" placeholder="Port env (PORT)" value="PORT" />
  </div>
  <div class="add-svc-actions">
    <button type="submit" class="btn btn-primary btn-sm">${ICONS.plus}<span>Save Service</span></button>
    <button type="button" class="btn btn-ghost btn-sm" id="cancel-add-svc">Cancel</button>
  </div>
</form>`;

  if (view.services.length === 0) {
    if (view.preparationStatus === 'discovered') {
      return `${controlsBar}\n${renderOnboardingCard(view)}`;
    }
    return `${controlsBar}
<div class="empty-box">
  <span>No services configured yet. Run Setup Wizard to pick scripts or add one above.</span>
  ${actionButton('Setup Wizard', 'setupWizard', view.path, { variant: 'primary', size: 'sm', icon: 'wand' })}
  ${actionButton('Edit Config', 'createConfig', view.path, { variant: 'secondary', size: 'sm', icon: 'file' })}
</div>`;
  }

  const pinnedServices = view.services.filter((service) => pinnedSet.has(service.name));
  const unpinnedServices = view.services.filter((service) => !pinnedSet.has(service.name));
  const stackSection =
    pinnedServices.length > 0
      ? `<section class="stack-section">
<div class="section-head"><span class="section-title">★ My Stack</span><span class="pill pill-muted">${pinnedServices.length} pinned</span></div>
<div class="svc-list">${pinnedServices.map((service) => renderServiceRow(view, service, pinnedSet)).join('\n')}</div>
</section>`
      : view.services.length > 4
        ? `<div class="stack-tip">Tip: Click <strong>☆</strong> on the services you run daily (e.g. backend + frontend) to pin them into <strong>★ My Stack</strong> for 1-click launching.</div>`
        : '';

  if (unpinnedServices.length === 0) {
    return `${controlsBar}\n${stackSection}`;
  }

  const items = groupServices(unpinnedServices, groupingMode);
  const hasGroups = items.some((item) => item.kind === 'group');
  const otherTitle =
    pinnedServices.length > 0 ? 'Other Services' : hasGroups ? 'All Services' : 'Services';
  if (!hasGroups) {
    return `${controlsBar}
${stackSection}
<section class="all-section">
<div class="section-head"><span class="section-title">${otherTitle}</span><span class="pill pill-muted">${unpinnedServices.length}</span></div>
<div class="svc-list">${unpinnedServices.map((service) => renderServiceRow(view, service, pinnedSet)).join('\n')}</div>
</section>`;
  }

  const ungrouped: ServiceView[] = [];
  const blocks: string[] = [];
  const flushUngrouped = (): void => {
    if (ungrouped.length === 0) {
      return;
    }
    blocks.push(
      `<div class="svc-list">${ungrouped.splice(0).map((service) => renderServiceRow(view, service, pinnedSet)).join('\n')}</div>`,
    );
  };

  for (const item of items) {
    if (item.kind === 'service' && item.services[0] !== undefined) {
      ungrouped.push(item.services[0]);
      continue;
    }
    flushUngrouped();
    if (item.group !== undefined) {
      const names = item.services.map((service) => service.name);
      const running = item.services.filter((service) => service.runtime === 'running').length;
      const openAttr = running > 0 || item.services.length <= 4 ? ' open' : '';
      const groupAction =
        running > 0
          ? `${actionButton('Start Group', 'start', view.path, { serviceNames: names, variant: 'ghost', size: 'sm', icon: 'play' })} ${actionButton('Stop Group', 'stop', view.path, { serviceNames: names, variant: 'danger', size: 'sm', icon: 'stop' })}`
          : `${actionButton('Start Group', 'start', view.path, { serviceNames: names, variant: 'secondary', size: 'sm', icon: 'play' })} ${actionButton('Stop Group', 'stop', view.path, { serviceNames: names, variant: 'ghost', size: 'sm', icon: 'stop' })}`;
      blocks.push(`<details class="service-group"${openAttr}>
<summary><span class="group-title">${escapeHtml(item.group)}</span> <span class="pill ${running > 0 ? 'pill-ok' : 'pill-muted'}">${running}/${item.services.length} running</span> <span class="group-actions">${groupAction}</span></summary>
<div class="svc-list">${item.services.map((service) => renderServiceRow(view, service, pinnedSet)).join('\n')}</div>
</details>`);
    }
  }
  flushUngrouped();

  return `${controlsBar}
${stackSection}
<section class="all-section">
<div class="section-head"><span class="section-title">${otherTitle}</span><span class="pill pill-muted">${unpinnedServices.length}</span></div>
${blocks.join('\n')}
</section>`;
}

function renderPortsEnvTab(view: WorktreeView, allWorktrees: readonly WorktreeView[]): string {
  const rows = view.services
    .map((svc) => {
      const url = svc.urls[0];
      const portCell = svc.port === null ? '—' : `<code>:${svc.port}</code>`;
      const urlCell =
        url === undefined
          ? '<span class="muted">—</span>'
          : `<div class="endpoint-wrap">${actionButton(url, 'open', view.path, {
              serviceName: svc.name,
              variant: 'link',
              size: 'sm',
              icon: 'external',
            })}${actionButton('', 'copyText', view.path, {
              textToCopy: url,
              variant: 'icon',
              size: 'sm',
              icon: 'copy',
              title: `Copy ${url}`,
            })}</div>`;
      return `<tr>
<td><strong>${escapeHtml(svc.name)}</strong></td>
<td>${portCell}</td>
<td><code>${escapeHtml(svc.portVariable)}</code></td>
<td>${urlCell}</td>
</tr>`;
    })
    .join('\n');

  const globalAllocated: string[] = [];
  for (const wt of allWorktrees) {
    const branch = wt.branch ?? wt.path;
    for (const svc of wt.services) {
      if (svc.port !== null) {
        globalAllocated.push(
          `<span class="port-tag"><strong>:${svc.port}</strong> ${escapeHtml(branch)} / ${escapeHtml(svc.name)}</span>`,
        );
      }
    }
  }

  return `<div class="ports-pane">
<div class="ports-actions">
  ${actionButton('Open .env.worktree.local', 'openEnvFile', view.path, { variant: 'secondary', size: 'sm', icon: 'file' })}
  ${actionButton('Open Shared Config', 'createConfig', view.path, { variant: 'secondary', size: 'sm', icon: 'sliders' })}
</div>
${
  view.services.length === 0
    ? '<p class="empty">No ports allocated for this worktree yet. Prepare or start services to reserve ports.</p>'
    : `<table class="port-table">
<thead><tr><th>Service</th><th>Port</th><th>Env Var</th><th>Endpoint</th></tr></thead>
<tbody>${rows}</tbody>
</table>`
}
<div class="global-ports">
  <div class="section-head"><span class="section-title">All Reserved Ports Across Worktrees</span><span class="pill pill-muted">${globalAllocated.length}</span></div>
  <div class="port-tag-list">${globalAllocated.length > 0 ? globalAllocated.join('') : '<span class="muted">None allocated yet.</span>'}</div>
</div>
</div>`;
}

function renderOverallTab(allWorktrees: readonly WorktreeView[], selectedPath: string): string {
  const configured = allWorktrees.filter((wt) => wt.serviceCount > 0 || wt.lastError !== null || wt.statusError !== null);
  const unconfigured = allWorktrees.filter((wt) => wt.serviceCount === 0 && wt.lastError === null && wt.statusError === null);
  const totalServices = configured.reduce((sum, wt) => sum + wt.serviceCount, 0);
  const totalRunning = configured.reduce((sum, wt) => sum + wt.runningCount, 0);

  const ordered = [...configured].sort((a, b) => {
    if (b.runningCount !== a.runningCount) { return b.runningCount - a.runningCount; }
    if (a.path === selectedPath) { return -1; }
    if (b.path === selectedPath) { return 1; }
    if (a.isCurrent !== b.isCurrent) { return a.isCurrent ? -1 : 1; }
    return (a.branch ?? a.path).localeCompare(b.branch ?? b.path);
  });

  const cards = ordered
    .map((wt) => {
      const label = escapeHtml(wt.branch ?? wt.path);
      const isSelected = wt.path === selectedPath;
      const rows = wt.services
        .map((svc) => {
          const isRunning = svc.runtime === 'running' || svc.runtime === 'starting';
          const dotColor =
            svc.runtime === 'running'
              ? 'var(--vscode-testing-iconPassed, #3fb950)'
              : svc.runtime === 'failed'
                ? 'var(--vscode-errorForeground, #f85149)'
                : svc.runtime === 'starting'
                  ? 'var(--vscode-editorWarning-foreground, #d29922)'
                  : 'var(--vscode-descriptionForeground)';
          const statusClass =
            svc.runtime === 'running'
              ? 'status-ok'
              : svc.runtime === 'failed'
                ? 'status-err'
                : svc.runtime === 'starting'
                  ? 'status-warn'
                  : 'status-muted';
          const firstUrl = svc.urls[0];
          const endpoint =
            isRunning && firstUrl !== undefined
              ? actionButton(firstUrl, 'open', wt.path, {
                  serviceName: svc.name,
                  variant: 'link',
                  size: 'sm',
                  icon: 'external',
                })
              : svc.port !== null
                ? `<span class="port-chip">:${svc.port}</span>`
                : '<span class="muted">—</span>';
          const toggleBtn = isRunning
            ? actionButton('Stop', 'stop', wt.path, { serviceNames: [svc.name], variant: 'danger', size: 'sm', icon: 'stop' })
            : actionButton('Start', 'start', wt.path, { serviceNames: [svc.name], variant: 'secondary', size: 'sm', icon: 'play' });
          return `<div class="ov-svc-row">
  <div class="ov-svc-main">
    <span class="dot" style="background:${dotColor}"></span>
    <strong>${escapeHtml(svc.name)}</strong>
    <span class="chip-dir">${escapeHtml(svc.directory)}</span>
    <span class="status ${statusClass}">${escapeHtml(svc.runtime)}</span>
  </div>
  <div class="ov-svc-right">
    ${endpoint}
    ${toggleBtn}
    ${actionButton('Terminal', 'openTerminal', wt.path, { serviceName: svc.name, variant: 'ghost', size: 'sm', icon: 'terminal' })}
  </div>
</div>`;
        })
        .join('\n');

      const wtActions = [
        isSelected ? '<span class="pill pill-accent">viewing</span>' : actionButton('Inspect', 'selectWorktree', wt.path, { variant: 'ghost', size: 'sm' }),
        wt.runningCount > 0 ? actionButton(`Stop (${wt.runningCount})`, 'stop', wt.path, { variant: 'danger', size: 'sm', icon: 'stop' }) : '',
        wt.runningCount < wt.serviceCount ? actionButton('Start All', 'start', wt.path, { variant: 'secondary', size: 'sm', icon: 'play' }) : '',
      ]
        .filter((part) => part.length > 0)
        .join(' ');

      return `<div class="ov-card${wt.runningCount > 0 ? ' is-live' : ''}">
  <div class="ov-card-head">
    <div class="ov-card-title">
      <strong>${label}</strong>
      ${wt.isCurrent ? '<span class="pill pill-accent">current</span>' : ''}
      <span class="pill ${wt.runningCount > 0 ? 'pill-ok' : 'pill-muted'}">${wt.runningCount}/${wt.serviceCount} running</span>
    </div>
    <div class="ov-card-actions">${wtActions}</div>
  </div>
  ${rows.length > 0 ? `<div class="ov-svc-list">${rows}</div>` : `<div class="muted-sm">No services configured on this branch.</div>`}
</div>`;
    })
    .join('\n');

  const unconfiguredSection =
    unconfigured.length > 0
      ? `<details class="service-group">
<summary><span class="group-title">Unconfigured Worktrees</span> <span class="pill pill-muted">${unconfigured.length}</span></summary>
<div class="ov-unconf-list">
${unconfigured
  .map(
    (wt) => `<div class="ov-unconf-row">
  <span>${escapeHtml(wt.branch ?? wt.path)}${wt.isCurrent ? ' (current)' : ''}</span>
  <div class="ov-card-actions">
    ${actionButton('Setup Wizard', 'setupWizard', wt.path, { variant: 'secondary', size: 'sm', icon: 'wand' })}
    ${actionButton('Open', 'selectWorktree', wt.path, { variant: 'ghost', size: 'sm' })}
  </div>
</div>`,
  )
  .join('\n')}
</div>
</details>`
      : '';

  return `<div class="overall-pane">
  <div class="section-head">
    <span class="section-title">All Repository Worktrees &amp; Services</span>
    <span class="pill ${totalRunning > 0 ? 'pill-ok' : 'pill-muted'}">${totalRunning}/${totalServices} running across ${configured.length} active branch(es)</span>
  </div>
  ${ordered.length > 0 ? `<div class="ov-grid">${cards}</div>` : `<div class="empty-box"><span>No worktrees have services configured yet. Open <strong>Setup &amp; Help</strong> to run the guided Setup Wizard.</span></div>`}
  ${unconfiguredSection}
</div>`;
}

function renderWorkspaceActions(view: WorktreeView, pinnedSet: ReadonlySet<string>): string {
  if (view.preparationStatus === 'discovered') {
    return [
      actionButton('Setup Wizard', 'setupWizard', view.path, {
        variant: 'primary',
        icon: 'wand',
        title: 'Guided 3-step service & dependency setup dialog',
      }),
      actionButton('Quick Start', 'prepareAndStart', view.path, {
        variant: 'secondary',
        icon: 'play',
      }),
      actionButton('Shell', 'openWorktreeTerminal', view.path, {
        variant: 'ghost',
        icon: 'terminal',
      }),
      actionButton('Config', 'createConfig', view.path, {
        variant: 'ghost',
        icon: 'file',
        title: 'Edit shared repository config (not tracked by Git)',
      }),
    ].join(' ');
  }

  const pinnedInView = view.services.filter((service) => pinnedSet.has(service.name));
  const buttons: string[] = [];

  if (pinnedInView.length > 0) {
    buttons.push(
      actionButton(`Start My Stack (${pinnedInView.length})`, 'startStack', view.path, {
        variant: 'primary',
        icon: 'play',
      }),
    );
  } else if (view.serviceCount > 4) {
    buttons.push(
      actionButton('Choose & Start...', 'startStack', view.path, {
        variant: 'primary',
        icon: 'play',
        title: 'Pick which services to run and save as My Stack',
      }),
    );
  } else if (view.runningCount < view.serviceCount || view.serviceCount === 0) {
    buttons.push(
      actionButton('Start All', 'start', view.path, {
        variant: 'primary',
        icon: 'play',
      }),
    );
  }

  if (view.runningCount > 0) {
    buttons.push(
      actionButton(`Stop (${view.runningCount})`, 'stop', view.path, {
        variant: 'danger',
        icon: 'stop',
      }),
    );
  } else if (pinnedInView.length === 0 && view.serviceCount <= 4 && view.serviceCount > 0) {
    buttons.push(actionButton('Stop', 'stop', view.path, { variant: 'ghost', icon: 'stop' }));
  }

  if (view.serviceCount > 0) {
    buttons.push(
      actionButton('Restart', 'restart', view.path, {
        variant: 'secondary',
        icon: 'restart',
      }),
    );
  }

  buttons.push(
    actionButton('Shell', 'openWorktreeTerminal', view.path, {
      variant: 'secondary',
      icon: 'terminal',
    }),
    actionButton('Setup Wizard', 'setupWizard', view.path, {
      variant: 'secondary',
      icon: 'wand',
    }),
    actionButton('Config', 'createConfig', view.path, {
      variant: 'ghost',
      icon: 'file',
      title: 'Edit shared repository config (not tracked by Git)',
    }),
    actionButton('Re-prepare', 'prepare', view.path, {
      variant: 'ghost',
      icon: 'sliders',
      title: 'Re-sync dependencies, .env files, and ports',
    }),
  );
  return buttons.join(' ');
}

function renderRailItem(view: WorktreeView, isSelected: boolean): string {
  const dotClass =
    view.statusError !== null || view.preparationStatus === 'error'
      ? 'dot-err'
      : view.runningCount > 0
        ? 'dot-ok'
        : view.preparationStatus === 'ready'
          ? 'dot-ready'
          : 'dot-muted';
  const countText =
    view.preparationStatus === 'discovered'
      ? 'not started'
      : view.serviceCount > 0
        ? `${view.runningCount}/${view.serviceCount} running`
        : view.preparationStatus;
  const search = `${view.branch ?? ''} ${view.path}`.toLowerCase();
  const active =
    view.isCurrent || view.runningCount > 0 || view.preparationStatus === 'ready' ? '1' : '0';
  const title = escapeHtml(view.branch ?? view.path);
  return `<button type="button" class="wt-item${isSelected ? ' is-selected' : ''}" data-action="selectWorktree" data-worktree-path="${escapeHtml(view.path)}" data-search="${escapeHtml(search)}" data-active="${active}">
  <span class="wt-dot ${dotClass}"></span>
  <span class="wt-info">
    <span class="wt-name">${title}</span>
    <span class="wt-sub">${view.isCurrent ? '<span class="tag-current">current</span> · ' : ''}${escapeHtml(countText)}</span>
  </span>
</button>`;
}

function renderCompactSwitcher(
  worktrees: readonly WorktreeView[],
  selectedPath: string,
): string {
  const options = worktrees
    .map((view) => {
      const name = view.branch ?? view.path;
      const state =
        view.preparationStatus === 'discovered'
          ? 'not started'
          : view.serviceCount > 0
            ? `${view.runningCount}/${view.serviceCount} running`
            : view.preparationStatus;
      const currentTag = view.isCurrent ? ' (current)' : '';
      const selectedAttr = view.path === selectedPath ? ' selected' : '';
      return `<option value="${escapeHtml(view.path)}"${selectedAttr}>${escapeHtml(`${name}${currentTag} — ${state}`)}</option>`;
    })
    .join('');
  return `<div class="compact-switcher">
<label for="wt-select">Branch</label>
<select id="wt-select">${options}</select>
</div>`;
}

function renderActiveBanner(worktrees: readonly WorktreeView[]): string {
  const activeItems: { view: WorktreeView; service: ServiceView }[] = [];
  for (const view of worktrees) {
    for (const service of view.services) {
      if (service.runtime === 'running') {
        activeItems.push({ view, service });
      }
    }
  }
  if (activeItems.length === 0) {
    return '';
  }
  const chips = activeItems
    .map(({ view, service }) => {
      const branch = escapeHtml(view.branch ?? view.path);
      const url = service.urls[0];
      const endpoint =
        url !== undefined
          ? actionButton(url, 'open', view.path, {
              serviceName: service.name,
              variant: 'link',
              size: 'sm',
              icon: 'external',
            })
          : service.port !== null
            ? `<span class="port-chip">:${service.port}</span>`
            : '';
      const stop = actionButton('', 'stop', view.path, {
        serviceName: service.name,
        variant: 'icon',
        size: 'sm',
        icon: 'stop',
        title: `Stop ${service.name}`,
      });
      return `<span class="active-chip"><span class="dot dot-ok pulse"></span><strong>${branch}</strong> / ${escapeHtml(service.name)} ${endpoint}${stop}</span>`;
    })
    .join('');
  return `<div class="active-strip"><span class="active-label">Live Now</span><div class="active-chips">${chips}</div></div>`;
}

function renderKpiStrip(
  worktrees: readonly WorktreeView[],
  selectedView: WorktreeView,
  totalRunning: number,
): string {
  const preparedCount = worktrees.filter((wt) => wt.preparationStatus === 'ready').length;
  const livePorts = worktrees
    .flatMap((wt) => wt.services.filter((s) => s.runtime === 'running' && s.port !== null).map((s) => `:${s.port}`))
    .slice(0, 4);
  const portsText = livePorts.length > 0 ? livePorts.join('  ') : 'None live';
  const strategy = selectedView.dependencyStrategy ?? 'auto';
  return `<div class="kpi-grid">
  <div class="kpi-card"><span class="kpi-label">Worktrees</span><strong class="kpi-value">${preparedCount} ready <span class="kpi-sub">/ ${worktrees.length}</span></strong></div>
  <div class="kpi-card"><span class="kpi-label">Live Services</span><strong class="kpi-value ${totalRunning > 0 ? 'kpi-ok' : ''}">${totalRunning} running</strong></div>
  <div class="kpi-card"><span class="kpi-label">Active Ports</span><strong class="kpi-value kpi-mono">${escapeHtml(portsText)}</strong></div>
  <div class="kpi-card"><span class="kpi-label">Deps Strategy</span><strong class="kpi-value">${escapeHtml(strategy)}</strong></div>
</div>`;
}

function renderSetupWizard(wizard: SetupWizardState): string {
  const rows =
    wizard.candidates.length === 0
      ? '<div class="empty-box">No scripts were detected automatically. Add a custom service below to get started.</div>'
      : wizard.candidates
          .map((cand, idx) => {
            const dirLabel = cand.directory === '.' ? 'root' : cand.directory;
            return `<div class="wiz-row" data-wiz-idx="${idx}" data-wiz-search="${escapeHtml(`${cand.name} ${dirLabel} ${cand.command}`.toLowerCase())}">
  <label class="wiz-check">
    <input type="checkbox" class="wiz-cb" ${cand.selected ? 'checked' : ''} />
    <span class="wiz-svc-title"><strong>${escapeHtml(cand.name)}</strong> <span class="chip-dir">${escapeHtml(dirLabel)}</span></span>
  </label>
  <div class="wiz-inputs">
    <input type="text" class="wiz-cmd" value="${escapeHtml(cand.command)}" placeholder="Command" title="Service command" />
    <input type="text" class="wiz-port" value="${escapeHtml(cand.portVariable)}" placeholder="PORT" title="Port environment variable" />
  </div>
</div>`;
          })
          .join('\n');

  const strategyCard = (
    value: SetupWizardState['dependencyStrategy'],
    title: string,
    desc: string,
    badge?: string,
  ): string => {
    const checked = wizard.dependencyStrategy === value ? ' checked' : '';
    const selectedClass = wizard.dependencyStrategy === value ? ' is-selected' : '';
    return `<label class="strategy-card${selectedClass}">
  <input type="radio" name="wiz-strategy" value="${value}"${checked} />
  <div class="strategy-body">
    <div class="strategy-title"><strong>${escapeHtml(title)}</strong>${badge === undefined ? '' : `<span class="pill pill-accent">${escapeHtml(badge)}</span>`}</div>
    <span>${escapeHtml(desc)}</span>
  </div>
</label>`;
  };

  const adoptNotice = !wizard.hasExistingNodeModules
    ? ''
    : `<label class="wiz-adopt">
  <input type="checkbox" id="wiz-adopt" checked />
  <div>
    <strong>Adopt existing <code>node_modules</code> in this worktree</strong>
    <span>An existing <code>node_modules</code> folder was detected here — keep it instead of throwing a conflict error.</span>
  </div>
</label>`;

  const selectedCount = wizard.candidates.filter((c) => c.selected).length;

  return `<section id="setup-wizard" class="wizard-shell" data-worktree-path="${escapeHtml(wizard.worktreePath)}" data-config-path="${escapeHtml(wizard.configPath)}">
  <div class="wizard-head">
    <div>
      <div class="wizard-kicker">Guided Setup</div>
      <h2>Configure Branchdock for ${escapeHtml(wizard.worktreeLabel)}</h2>
      <p class="muted-sm">Saves once to shared <code>${escapeHtml(wizard.configPath)}</code> — applies across all worktrees and never touches Git.</p>
    </div>
    ${actionButton('Cancel', 'cancelWizard', wizard.worktreePath, { variant: 'ghost' })}
  </div>

  <div class="wizard-stepper">
    <button type="button" class="wiz-tab is-active" data-wiz-goto="1"><span class="step-num">1</span> Select Services</button>
    <button type="button" class="wiz-tab" data-wiz-goto="2"><span class="step-num">2</span> Dependencies &amp; Ports</button>
    <button type="button" class="wiz-tab" data-wiz-goto="3"><span class="step-num">3</span> Review &amp; Launch</button>
  </div>

  <div class="wiz-panel" data-wiz-step="1">
    <div class="wiz-toolbar">
      <input id="wiz-search" type="search" placeholder="Filter ${wizard.candidates.length} detected scripts..." />
      <div class="wiz-presets">
        <button type="button" class="btn btn-secondary btn-sm" data-wiz-preset="recommended">Recommended</button>
        <button type="button" class="btn btn-ghost btn-sm" data-wiz-preset="all">All</button>
        <button type="button" class="btn btn-ghost btn-sm" data-wiz-preset="none">Clear</button>
      </div>
    </div>
    <div id="wiz-list" class="wiz-list">${rows}</div>
    <div class="wiz-custom-row">
      <input id="wiz-custom-name" type="text" placeholder="Custom name (e.g. worker)" />
      <input id="wiz-custom-dir" type="text" placeholder="Folder (.)" value="." />
      <input id="wiz-custom-cmd" type="text" placeholder="Command (e.g. npm run dev)" />
      <button type="button" class="btn btn-secondary btn-sm" id="wiz-add-custom">${ICONS.plus}<span>Add</span></button>
    </div>
    <div class="wiz-footer">
      <span id="wiz-count" class="muted-sm">${selectedCount} service(s) selected</span>
      <div class="wiz-footer-actions">
        ${actionButton('Cancel', 'cancelWizard', wizard.worktreePath, { variant: 'ghost' })}
        <button type="button" class="btn btn-primary" data-wiz-goto="2">Next: Dependencies &amp; Ports →</button>
      </div>
    </div>
  </div>

  <div class="wiz-panel" data-wiz-step="2" hidden>
    <div class="section-head"><span class="section-title">How should Branchdock handle <code>node_modules</code> across worktrees?</span></div>
    <div class="strategy-grid">
      ${strategyCard('auto', 'Auto', 'Symlinks node_modules when lockfiles match; runs isolated cached install if changed.', 'Recommended')}
      ${strategyCard('symlink', 'Always Symlink', 'Instant startup — shares node_modules directly with your main worktree.')}
      ${strategyCard('cached-install', 'Isolated Cached Install', 'Creates a separate node_modules per worktree using your package manager cache.')}
    </div>
    ${adoptNotice}
    <div class="wiz-footer">
      <button type="button" class="btn btn-secondary" data-wiz-goto="1">← Back</button>
      <div class="wiz-footer-actions">
        <button type="button" class="btn btn-primary" data-wiz-goto="3">Next: Review &amp; Launch →</button>
      </div>
    </div>
  </div>

  <div class="wiz-panel" data-wiz-step="3" hidden>
    <div class="review-box">
      <div class="review-row"><span class="review-k">Shared Config File</span><code id="wiz-rev-config">${escapeHtml(wizard.configPath)}</code></div>
      <div class="review-row"><span class="review-k">Dependency Strategy</span><strong id="wiz-rev-strategy">${escapeHtml(wizard.dependencyStrategy)}</strong></div>
      <div class="review-row"><span class="review-k">Selected Services</span><div id="wiz-rev-services" class="review-svcs"></div></div>
    </div>
    <div class="wiz-footer">
      <button type="button" class="btn btn-secondary" data-wiz-goto="2">← Back</button>
      <div class="wiz-footer-actions">
        <button type="button" class="btn btn-secondary" data-wiz-finish="save">Save Config Only</button>
        <button type="button" class="btn btn-secondary" data-wiz-finish="prepare">Save &amp; Prepare</button>
        <button type="button" class="btn btn-primary" data-wiz-finish="start">${ICONS.play}<span>Save &amp; Start Services</span></button>
      </div>
    </div>
  </div>
</section>`;
}

function renderSelectedWorkspace(
  view: WorktreeView,
  allWorktrees: readonly WorktreeView[],
  groupingMode: ServiceGroupingMode,
  pinnedSet: ReadonlySet<string>,
): string {
  const statePill =
    view.preparationStatus === 'error' || view.statusError !== null
      ? '<span class="pill pill-err">error</span>'
      : view.preparationStatus === 'ready'
        ? '<span class="pill pill-ok">ready</span>'
        : view.preparationStatus === 'preparing'
          ? '<span class="pill pill-warn">preparing</span>'
          : '<span class="pill pill-muted">not started</span>';
  const badges = [
    view.isCurrent ? '<span class="pill pill-accent">current</span>' : '',
    view.isMain ? '<span class="pill pill-muted">main</span>' : '',
    statePill,
    view.serviceCount > 0
      ? `<span class="pill ${view.runningCount > 0 ? 'pill-ok' : 'pill-muted'}">${view.runningCount}/${view.serviceCount} running</span>`
      : '',
    view.stale ? '<span class="pill pill-warn">stale</span>' : '',
    view.isPrunable ? '<span class="pill pill-warn">missing folder</span>' : '',
  ]
    .filter((part) => part.length > 0)
    .join(' ');

  const error = view.statusError ?? view.lastError;
  const hasNodeModulesConflict = error !== null && error.includes('node_modules');
  const subtitleParts = [escapeHtml(view.path)];
  if (view.dependencyStrategy !== null) {
    subtitleParts.push(escapeHtml(view.dependencyStrategy));
  }
  const subtitle = subtitleParts.join(' · ');

  const recovery =
    error === null
      ? ''
      : `<div class="error-box"><p class="error">${escapeHtml(error)}</p>${
          hasNodeModulesConflict
            ? `<div class="actions">${actionButton('Use Existing node_modules & Start', 'adoptPrepareAndStart', view.path, { variant: 'primary', icon: 'play' })} ${actionButton('Replace node_modules & Start', 'forcePrepareAndStart', view.path, { variant: 'secondary' })}</div>`
            : ''
        }</div>`;

  const title = escapeHtml(view.branch ?? view.path);
  const totalServicesAll = allWorktrees.reduce((sum, wt) => sum + wt.serviceCount, 0);
  const defaultTab = view.services.length === 0 ? 'setup' : 'services';
  return `<section class="workspace-card" data-worktree-path="${escapeHtml(view.path)}" data-default-tab="${defaultTab}">
<div class="ws-header">
  <div class="ws-title-row"><h2>${title}</h2><span class="badges">${badges}</span></div>
  <p class="path">${subtitle}</p>
  <div class="actions">${renderWorkspaceActions(view, pinnedSet)}</div>
</div>
${recovery}
<div class="tabs" role="tablist">
  <button type="button" class="tab-btn${defaultTab === 'setup' ? ' is-active' : ''}" data-tab="setup">Setup &amp; Help</button>
  <button type="button" class="tab-btn${defaultTab === 'services' ? ' is-active' : ''}" data-tab="services">Services (${view.serviceCount})</button>
  <button type="button" class="tab-btn" data-tab="overall">Overall (${totalServicesAll})</button>
  <button type="button" class="tab-btn" data-tab="ports">Ports &amp; Env</button>
</div>
<div class="tab-panel" data-tab-panel="setup"${defaultTab === 'setup' ? '' : ' hidden'}>
  ${renderOnboardingCard(view)}
  <div class="help-grid">
    <div class="help-item"><strong>Zero-Noise Config</strong><span>All service edits save to <code>.git/branchdock/config.json</code> and apply to every branch without touching <code>git status</code>.</span></div>
    <div class="help-item"><strong>Built-in Terminal Logs</strong><span>Click <b>Terminal</b> on any service to stream live logs inside VS Code's integrated Terminal without popup console windows.</span></div>
    <div class="help-item"><strong>CLI Commands</strong><span>Use <code>bd start</code>, <code>bd status</code>, <code>bd stop</code>, or <code>bd clean</code> from any terminal inside this repo.</span></div>
  </div>
</div>
<div class="tab-panel" data-tab-panel="services"${defaultTab === 'services' ? '' : ' hidden'}>
  ${renderServicesTab(view, groupingMode, pinnedSet)}
</div>
<div class="tab-panel" data-tab-panel="overall" hidden>
  ${renderOverallTab(allWorktrees, view.path)}
</div>
<div class="tab-panel" data-tab-panel="ports" hidden>
  ${renderPortsEnvTab(view, allWorktrees)}
</div>
</section>`;
}

function renderLogView(logView: LogView | null): string {
  if (logView === null) {
    return `<section id="log-panel" class="panel" hidden>
<div class="panel-head"><h2 id="log-title"></h2></div>
<pre id="log-content"></pre>
</section>`;
  }
  const content =
    logView.error ??
    (logView.text.length > 0 ? logView.text : '(no log output yet)');
  return `<section id="log-panel" class="panel">
<div class="panel-head"><h2 id="log-title">Logs: ${escapeHtml(logView.serviceName)} (${escapeHtml(logView.worktreePath)})</h2></div>
<pre id="log-content">${escapeHtml(content)}</pre>
</section>`;
}

const STYLES = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size, 13px); color: var(--vscode-foreground); padding: 14px 18px 28px; margin: 0; }
.ico { width: 13px; height: 13px; flex-shrink: 0; }
.topbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 12px; }
.topbar-title { display: flex; align-items: center; gap: 10px; }
.logo-badge { width: 26px; height: 26px; border-radius: 7px; display: inline-flex; align-items: center; justify-content: center; background: linear-gradient(135deg, rgba(55,148,255,0.28), rgba(46,160,67,0.24)); border: 1px solid var(--vscode-focusBorder); font-weight: 700; font-size: 12px; letter-spacing: 0.04em; }
.topbar h1 { font-size: 1.28em; font-weight: 600; margin: 0; }
.subtitle { font-size: 0.86em; color: var(--vscode-descriptionForeground); }
.toolbar-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-bottom: 12px; }
@media (max-width: 680px) { .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.kpi-card { border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 8px 11px; background: color-mix(in srgb, var(--vscode-sideBar-background, transparent) 75%, var(--vscode-editor-background)); display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.kpi-label { font-size: 0.76em; text-transform: uppercase; letter-spacing: 0.05em; color: var(--vscode-descriptionForeground); }
.kpi-value { font-size: 1.05em; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kpi-sub { font-weight: 400; color: var(--vscode-descriptionForeground); font-size: 0.85em; }
.kpi-ok { color: var(--vscode-testing-iconPassed, #3fb950); }
.kpi-mono { font-family: var(--vscode-editor-font-family); font-size: 0.94em; }
.active-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 8px; border: 1px solid rgba(46, 160, 67, 0.35); background: rgba(46, 160, 67, 0.08); margin-bottom: 12px; }
.active-label { font-size: 0.78em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--vscode-testing-iconPassed, #3fb950); }
.active-chips { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.active-chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 999px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); font-size: 0.86em; white-space: nowrap; }
.workspace-layout { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: 12px; align-items: start; }
.compact-switcher { display: none; align-items: center; gap: 8px; margin-bottom: 10px; padding: 7px 10px; border: 1px solid var(--vscode-panel-border); border-radius: 8px; background: var(--vscode-sideBar-background, transparent); }
.compact-switcher label { font-size: 0.82em; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--vscode-descriptionForeground); white-space: nowrap; }
.compact-switcher select { flex: 1 1 auto; min-width: 0; background: var(--vscode-dropdown-background, var(--vscode-input-background)); color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground)); border: 1px solid var(--vscode-dropdown-border, var(--vscode-panel-border)); padding: 5px 8px; border-radius: 5px; font-family: inherit; font-size: 0.92em; }
@media (max-width: 920px) {
  .workspace-layout { grid-template-columns: 1fr; }
  .rail { display: none; }
  .compact-switcher { display: flex; }
}
.rail { border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 10px; background: var(--vscode-sideBar-background, transparent); }
.rail-controls { display: flex; flex-direction: column; gap: 6px; margin-bottom: 8px; }
.rail-controls input[type="search"] { width: 100%; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); padding: 5px 9px; border-radius: 5px; font-size: 0.88em; }
.filter-label { display: inline-flex; align-items: center; gap: 6px; font-size: 0.84em; color: var(--vscode-descriptionForeground); cursor: pointer; user-select: none; }
.rail-list { display: flex; flex-direction: column; gap: 3px; max-height: 66vh; overflow-y: auto; }
.wt-item { width: 100%; text-align: left; display: flex; align-items: flex-start; gap: 8px; padding: 7px 9px; border-radius: 6px; border: 1px solid transparent; background: transparent; color: var(--vscode-foreground); cursor: pointer; font-family: inherit; }
.wt-item:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.12)); }
.wt-item.is-selected { background: var(--vscode-list-activeSelectionBackground, rgba(55,148,255,0.18)); border-color: var(--vscode-focusBorder); }
.wt-dot { width: 8px; height: 8px; border-radius: 50%; margin-top: 5px; flex-shrink: 0; }
.dot-ok, .status-ok .dot { background: var(--vscode-testing-iconPassed, #3fb950); }
.dot-err, .status-err .dot { background: var(--vscode-errorForeground, #f85149); }
.dot-ready { background: var(--vscode-textLink-foreground, #3794ff); }
.dot-muted, .status-muted .dot { background: var(--vscode-descriptionForeground); opacity: 0.65; }
.status-warn .dot { background: var(--vscode-editorWarning-foreground, #d29922); }
@keyframes pulseBeacon { 0%, 100% { box-shadow: 0 0 0 0 rgba(63,185,80,0.45); } 50% { box-shadow: 0 0 0 4px rgba(63,185,80,0); } }
.pulse { animation: pulseBeacon 2s infinite; }
.wt-info { display: flex; flex-direction: column; min-width: 0; gap: 2px; }
.wt-name { font-weight: 500; font-size: 0.92em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wt-sub { font-size: 0.8em; color: var(--vscode-descriptionForeground); }
.tag-current { color: var(--vscode-textLink-foreground, #3794ff); font-weight: 600; }
.workspace-card { border: 1px solid var(--vscode-panel-border); border-radius: 9px; padding: 14px 16px; background: var(--vscode-editor-background); min-width: 0; }
.ws-header { padding-bottom: 12px; border-bottom: 1px solid var(--vscode-panel-border); margin-bottom: 10px; }
.ws-title-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 4px; }
.ws-title-row h2 { margin: 0; font-size: 1.18em; font-weight: 600; }
.badges { display: inline-flex; flex-wrap: wrap; gap: 5px; align-items: center; }
.pill { display: inline-flex; align-items: center; padding: 1px 8px; border-radius: 999px; font-size: 0.77em; font-weight: 500; }
.pill-accent { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.pill-muted { background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.18)); color: var(--vscode-descriptionForeground); }
.pill-ok { background: rgba(46, 160, 67, 0.18); color: var(--vscode-testing-iconPassed, #3fb950); }
.pill-warn { background: rgba(210, 153, 34, 0.2); color: var(--vscode-editorWarning-foreground, #d29922); }
.pill-err { background: rgba(248, 81, 73, 0.18); color: var(--vscode-errorForeground, #f85149); }
.path { margin: 0 0 10px; font-size: 0.83em; font-family: var(--vscode-editor-font-family); color: var(--vscode-descriptionForeground); word-break: break-all; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; }
.btn { display: inline-flex; align-items: center; gap: 5px; border: 1px solid transparent; border-radius: 5px; padding: 4px 10px; font-size: 0.88em; font-family: inherit; cursor: pointer; line-height: 1.35; white-space: nowrap; transition: background 0.12s ease, border-color 0.12s ease; }
.btn-sm { padding: 3px 8px; font-size: 0.82em; }
.btn-primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.btn-primary:hover { background: var(--vscode-button-hoverBackground); }
.btn-secondary { background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.18)); color: var(--vscode-button-secondaryForeground, var(--vscode-foreground)); border-color: var(--vscode-panel-border); }
.btn-secondary:hover { background: var(--vscode-button-secondaryHoverBackground, rgba(128,128,128,0.28)); }
.btn-danger { background: rgba(248, 81, 73, 0.14); color: var(--vscode-errorForeground, #f85149); border-color: rgba(248, 81, 73, 0.35); }
.btn-danger:hover { background: rgba(248, 81, 73, 0.24); }
.btn-ghost { background: transparent; color: var(--vscode-descriptionForeground); }
.btn-ghost:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.16)); color: var(--vscode-foreground); }
.btn-icon { background: transparent; color: var(--vscode-descriptionForeground); padding: 2px 4px; border-radius: 4px; }
.btn-icon:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.18)); color: var(--vscode-foreground); }
.btn-star { background: transparent; color: var(--vscode-descriptionForeground); padding: 1px 4px; font-size: 1.05em; line-height: 1; }
.btn-star.is-active, .btn-star:hover { color: var(--vscode-editorWarning-foreground, #e3b341); }
.btn-link { background: transparent; color: var(--vscode-textLink-foreground, #3794ff); padding: 0; font-family: var(--vscode-editor-font-family); font-size: 0.86em; text-decoration: none; }
.btn-link:hover { text-decoration: underline; }
.tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--vscode-panel-border); margin-bottom: 12px; }
.tab-btn { background: transparent; color: var(--vscode-descriptionForeground); border: none; border-bottom: 2px solid transparent; padding: 6px 12px; font-family: inherit; font-size: 0.9em; font-weight: 500; cursor: pointer; margin-bottom: -1px; }
.tab-btn:hover { color: var(--vscode-foreground); }
.tab-btn.is-active { color: var(--vscode-foreground); border-bottom-color: var(--vscode-focusBorder); font-weight: 600; }
.svc-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 10px; }
.svc-search-wrap { flex: 1 1 180px; }
.svc-search-wrap input { width: 100%; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); padding: 5px 9px; border-radius: 5px; font-size: 0.88em; }
.filter-pills { display: flex; flex-wrap: wrap; gap: 4px; }
.fpill { border: 1px solid var(--vscode-panel-border); background: transparent; color: var(--vscode-descriptionForeground); border-radius: 999px; padding: 2px 9px; font-size: 0.8em; font-family: inherit; cursor: pointer; }
.fpill.is-active { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); border-color: transparent; }
.fpill-err.is-active { background: rgba(248, 81, 73, 0.22); color: var(--vscode-errorForeground, #f85149); }
.svc-toolbar-right { display: inline-flex; gap: 4px; align-items: center; }
.add-svc-form { border: 1px solid var(--vscode-focusBorder); border-radius: 7px; padding: 10px; margin-bottom: 12px; background: rgba(55, 148, 255, 0.05); }
.add-svc-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 6px; margin-bottom: 8px; }
.add-svc-grid input { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); padding: 5px 8px; border-radius: 4px; font-size: 0.86em; font-family: inherit; }
.add-svc-actions { display: flex; gap: 6px; }
.setup-guide { border: 1px solid var(--vscode-focusBorder); border-radius: 8px; padding: 12px 14px; background: linear-gradient(180deg, rgba(55,148,255,0.07), transparent); margin-bottom: 12px; }
.setup-guide-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 10px; margin-bottom: 10px; }
.setup-guide-head h3 { margin: 0; font-size: 1.02em; font-weight: 600; }
.muted-sm { margin: 3px 0 0; font-size: 0.84em; color: var(--vscode-descriptionForeground); }
.setup-steps { display: flex; flex-direction: column; gap: 7px; }
.setup-step { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 6px; border: 1px solid var(--vscode-panel-border); background: var(--vscode-editor-background); flex-wrap: wrap; }
.setup-step.step-done { border-color: rgba(46, 160, 67, 0.4); }
.step-num { width: 22px; height: 22px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 0.8em; font-weight: 700; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); flex-shrink: 0; }
.setup-step.step-done .step-num { background: rgba(46, 160, 67, 0.25); color: var(--vscode-testing-iconPassed, #3fb950); }
.step-body { flex: 1 1 200px; display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.step-body strong { font-size: 0.9em; }
.step-body span { font-size: 0.82em; color: var(--vscode-descriptionForeground); }
.stack-section { border: 1px solid rgba(227, 179, 65, 0.4); border-radius: 8px; padding: 9px 12px; margin-bottom: 12px; background: rgba(227, 179, 65, 0.05); }
.stack-tip { font-size: 0.86em; color: var(--vscode-descriptionForeground); padding: 7px 10px; border: 1px dashed var(--vscode-panel-border); border-radius: 6px; margin-bottom: 10px; }
.section-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.section-title { font-size: 0.8em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--vscode-descriptionForeground); }
.service-group { border: 1px solid var(--vscode-panel-border); border-radius: 7px; padding: 7px 11px; margin: 8px 0; }
.service-group summary { cursor: pointer; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 2px 0; }
.group-title { font-weight: 600; }
.group-actions { margin-left: auto; display: inline-flex; gap: 6px; }
.svc-list { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
.svc-card { border: 1px solid var(--vscode-panel-border); border-radius: 7px; padding: 8px 10px; background: color-mix(in srgb, var(--vscode-sideBar-background, transparent) 45%, var(--vscode-editor-background)); }
.svc-card.is-running { border-color: rgba(46, 160, 67, 0.45); }
.svc-card.is-failed { border-color: rgba(248, 81, 73, 0.45); }
.svc-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
.svc-main { display: flex; align-items: flex-start; gap: 6px; min-width: 180px; flex: 1 1 240px; }
.svc-meta { min-width: 0; }
.svc-title { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.svc-name { font-weight: 600; }
.chip-dir, .chip-dep { font-size: 0.76em; padding: 0 6px; border-radius: 4px; background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.16)); color: var(--vscode-descriptionForeground); font-family: var(--vscode-editor-font-family); }
.svc-cmd { display: flex; align-items: center; gap: 3px; font-size: 0.82em; color: var(--vscode-descriptionForeground); margin-top: 2px; }
.svc-cmd code { font-family: var(--vscode-editor-font-family); word-break: break-all; }
.svc-state { display: flex; align-items: center; gap: 10px; flex-wrap: nowrap; white-space: nowrap; }
.endpoint-wrap { display: inline-flex; align-items: center; gap: 4px; }
.svc-actions { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.status { display: inline-flex; align-items: center; gap: 6px; font-size: 0.86em; white-space: nowrap; }
.dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }
.status-ok { color: var(--vscode-testing-iconPassed, #3fb950); }
.status-warn { color: var(--vscode-editorWarning-foreground, #d29922); }
.status-err { color: var(--vscode-errorForeground, #f85149); }
.status-muted { color: var(--vscode-descriptionForeground); }
.port-chip { font-family: var(--vscode-editor-font-family); font-size: 0.85em; color: var(--vscode-descriptionForeground); }
.muted { color: var(--vscode-descriptionForeground); }
.ports-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
.port-table { border-collapse: collapse; width: 100%; margin-bottom: 14px; }
.port-table th { text-align: left; font-size: 0.78em; text-transform: uppercase; letter-spacing: 0.04em; color: var(--vscode-descriptionForeground); padding: 6px 8px; border-bottom: 1px solid var(--vscode-panel-border); }
.port-table td { padding: 7px 8px; border-bottom: 1px solid var(--vscode-panel-border); vertical-align: middle; }
.global-ports { margin-top: 10px; }
.port-tag-list { display: flex; flex-wrap: wrap; gap: 6px; }
.port-tag { font-size: 0.82em; padding: 3px 8px; border-radius: 5px; border: 1px solid var(--vscode-panel-border); background: var(--vscode-sideBar-background, transparent); font-family: var(--vscode-editor-font-family); }
.help-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; margin-top: 10px; }
.help-item { border: 1px solid var(--vscode-panel-border); border-radius: 7px; padding: 9px 11px; background: var(--vscode-sideBar-background, transparent); }
.help-item strong { display: block; margin-bottom: 3px; font-size: 0.9em; }
.help-item span { font-size: 0.83em; color: var(--vscode-descriptionForeground); line-height: 1.4; }
.error-box { border-left: 3px solid var(--vscode-errorForeground, #f85149); background: rgba(248, 81, 73, 0.08); padding: 8px 10px; border-radius: 0 6px 6px 0; margin: 8px 0 10px; }
.error { color: var(--vscode-errorForeground, #f85149); white-space: pre-wrap; margin: 0; font-size: 0.88em; }
.inline-error { margin-top: 6px; margin-left: 24px; color: var(--vscode-errorForeground, #f85149); background: rgba(248, 81, 73, 0.08); border-left: 2px solid var(--vscode-errorForeground, #f85149); padding: 5px 8px; font-family: var(--vscode-editor-font-family); font-size: 0.83em; white-space: pre-wrap; word-break: break-word; border-radius: 0 5px 5px 0; }
.empty { color: var(--vscode-descriptionForeground); font-size: 0.92em; margin: 8px 0; }
.empty-box { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; color: var(--vscode-descriptionForeground); font-size: 0.9em; padding: 8px 0; }
.panel { border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 12px 14px; margin-top: 12px; background: var(--vscode-editor-background); }
.panel-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
.panel h2 { font-size: 0.96em; margin: 0; }
pre { white-space: pre-wrap; word-break: break-word; max-height: 280px; overflow: auto; padding: 10px; border-radius: 5px; background: var(--vscode-textCodeBlock-background); margin: 0; font-family: var(--vscode-editor-font-family); font-size: 0.86em; }
.wizard-shell { border: 1px solid var(--vscode-focusBorder); border-radius: 10px; padding: 16px 18px; background: var(--vscode-editor-background); max-width: 920px; margin: 0 auto; }
.wizard-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--vscode-panel-border); }
.wizard-kicker { font-size: 0.76em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--vscode-textLink-foreground, #3794ff); margin-bottom: 2px; }
.wizard-head h2 { margin: 0; font-size: 1.25em; }
.wizard-stepper { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin: 12px 0; }
.wiz-tab { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 7px; border: 1px solid var(--vscode-panel-border); background: var(--vscode-sideBar-background, transparent); color: var(--vscode-descriptionForeground); cursor: pointer; font-family: inherit; font-size: 0.88em; font-weight: 500; text-align: left; }
.wiz-tab.is-active { border-color: var(--vscode-focusBorder); color: var(--vscode-foreground); background: rgba(55,148,255,0.1); font-weight: 600; }
.wiz-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 10px; }
.wiz-toolbar input[type="search"] { flex: 1 1 200px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); padding: 6px 10px; border-radius: 5px; font-size: 0.9em; }
.wiz-presets { display: inline-flex; gap: 4px; }
.wiz-list { display: flex; flex-direction: column; gap: 6px; max-height: 330px; overflow-y: auto; padding-right: 4px; margin-bottom: 10px; }
.wiz-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; border-radius: 6px; border: 1px solid var(--vscode-panel-border); background: color-mix(in srgb, var(--vscode-sideBar-background, transparent) 50%, var(--vscode-editor-background)); }
.wiz-check { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; min-width: 190px; flex: 1 1 220px; }
.wiz-svc-title { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.wiz-inputs { display: flex; gap: 6px; flex: 2 1 280px; }
.wiz-inputs input { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); padding: 4px 8px; border-radius: 4px; font-family: var(--vscode-editor-font-family); font-size: 0.84em; }
.wiz-cmd { flex: 1 1 190px; }
.wiz-port { width: 84px; }
.wiz-custom-row { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 10px; border-radius: 6px; border: 1px dashed var(--vscode-panel-border); margin-bottom: 12px; }
.wiz-custom-row input { flex: 1 1 120px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); padding: 4px 8px; border-radius: 4px; font-size: 0.85em; }
.strategy-grid { display: flex; flex-direction: column; gap: 8px; margin: 8px 0 12px; }
.strategy-card { display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; border-radius: 7px; border: 1px solid var(--vscode-panel-border); cursor: pointer; background: var(--vscode-sideBar-background, transparent); }
.strategy-card.is-selected { border-color: var(--vscode-focusBorder); background: rgba(55,148,255,0.08); }
.strategy-body { display: flex; flex-direction: column; gap: 2px; }
.strategy-title { display: flex; align-items: center; gap: 8px; }
.strategy-body span { font-size: 0.84em; color: var(--vscode-descriptionForeground); }
.wiz-adopt { display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; border-radius: 7px; border: 1px solid rgba(46,160,67,0.45); background: rgba(46,160,67,0.08); cursor: pointer; margin-bottom: 12px; }
.wiz-adopt span { display: block; font-size: 0.83em; color: var(--vscode-descriptionForeground); margin-top: 2px; }
.review-box { border: 1px solid var(--vscode-panel-border); border-radius: 7px; padding: 12px; margin-bottom: 12px; display: flex; flex-direction: column; gap: 10px; }
.review-row { display: flex; flex-direction: column; gap: 4px; }
.review-k { font-size: 0.78em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--vscode-descriptionForeground); }
.review-svcs { display: flex; flex-wrap: wrap; gap: 6px; }
.wiz-footer { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; padding-top: 10px; border-top: 1px solid var(--vscode-panel-border); }
.wiz-footer-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.overall-pane { display: flex; flex-direction: column; gap: 12px; }
.ov-grid { display: flex; flex-direction: column; gap: 10px; }
.ov-card { border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 10px 12px; background: color-mix(in srgb, var(--vscode-sideBar-background, transparent) 55%, var(--vscode-editor-background)); }
.ov-card.is-live { border-color: rgba(63,185,80,0.45); }
.ov-card-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; }
.ov-card-title { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ov-card-actions { display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.ov-svc-list { display: flex; flex-direction: column; gap: 5px; }
.ov-svc-row { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; padding: 5px 8px; border-radius: 5px; border: 1px solid var(--vscode-panel-border); background: var(--vscode-editor-background); }
.ov-svc-main { display: inline-flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.ov-svc-right { display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.ov-unconf-list { display: flex; flex-direction: column; gap: 6px; padding: 4px 10px 10px; }
.ov-unconf-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 4px 0; border-bottom: 1px solid var(--vscode-panel-border); font-size: 0.88em; }
.ov-unconf-row:last-child { border-bottom: none; }
`;

const SCRIPT = `
(function () {
  const api = acquireVsCodeApi();
  const uiState = Object.assign({ tab: '', svcFilter: 'all', svcQuery: '' }, api.getState() || {});
  const saveState = () => api.setState(uiState);

  document.addEventListener('click', (event) => {
    const tabBtn = event.target instanceof Element ? event.target.closest('button[data-tab]') : null;
    if (tabBtn instanceof HTMLElement && tabBtn.dataset.tab) {
      uiState.tab = tabBtn.dataset.tab;
      saveState();
      applyTab();
      return;
    }
    const pillBtn = event.target instanceof Element ? event.target.closest('button[data-svc-filter]') : null;
    if (pillBtn instanceof HTMLElement && pillBtn.dataset.svcFilter) {
      uiState.svcFilter = pillBtn.dataset.svcFilter;
      saveState();
      applyServiceFilter();
      return;
    }
    const target = event.target instanceof Element ? event.target.closest('button[data-action]') : null;
    if (!target) { return; }
    event.preventDefault();
    api.postMessage({
      type: 'action',
      action: target.dataset.action,
      worktreePath: target.dataset.worktreePath,
      serviceName: target.dataset.serviceName,
      serviceNames: target.dataset.serviceNames,
      text: target.dataset.text,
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

  const applyTab = () => {
    const wsCard = document.querySelector('.workspace-card[data-default-tab]');
    const fallbackTab =
      wsCard instanceof HTMLElement && wsCard.dataset.defaultTab ? wsCard.dataset.defaultTab : 'services';
    const desired = uiState.tab || fallbackTab;
    const validTab = document.querySelector('.tab-btn[data-tab="' + desired + '"]') ? desired : fallbackTab;
    for (const btn of document.querySelectorAll('.tab-btn[data-tab]')) {
      if (btn instanceof HTMLElement) {
        btn.classList.toggle('is-active', btn.dataset.tab === validTab);
      }
    }
    for (const panel of document.querySelectorAll('.tab-panel[data-tab-panel]')) {
      if (panel instanceof HTMLElement) {
        panel.hidden = panel.dataset.tabPanel !== validTab;
      }
    }
  };

  const svcFilterInput = document.getElementById('svc-filter');
  const applyServiceFilter = () => {
    const query = (uiState.svcQuery || '').trim().toLowerCase();
    for (const btn of document.querySelectorAll('.fpill[data-svc-filter]')) {
      if (btn instanceof HTMLElement) {
        btn.classList.toggle('is-active', btn.dataset.svcFilter === uiState.svcFilter);
      }
    }
    for (const card of document.querySelectorAll('.svc-card')) {
      if (!(card instanceof HTMLElement)) { continue; }
      const hay = card.dataset.svcSearch || '';
      const runtime = card.dataset.svcRuntime || 'stopped';
      const pinned = card.dataset.svcPinned === '1';
      const matchesText = query.length === 0 || hay.includes(query);
      const matchesPill =
        uiState.svcFilter === 'all' ||
        (uiState.svcFilter === 'pinned' && pinned) ||
        (uiState.svcFilter === 'running' && (runtime === 'running' || runtime === 'starting')) ||
        (uiState.svcFilter === 'failed' && runtime === 'failed');
      card.hidden = !(matchesText && matchesPill);
    }
  };
  if (svcFilterInput instanceof HTMLInputElement) {
    svcFilterInput.value = uiState.svcQuery || '';
    svcFilterInput.addEventListener('input', () => {
      uiState.svcQuery = svcFilterInput.value;
      saveState();
      applyServiceFilter();
    });
  }

  const filterInput = document.getElementById('wt-filter');
  const activeOnly = document.getElementById('wt-active-only');
  const applyFilter = () => {
    const query = filterInput instanceof HTMLInputElement ? filterInput.value.trim().toLowerCase() : '';
    const onlyActive = activeOnly instanceof HTMLInputElement ? activeOnly.checked : false;
    for (const item of document.querySelectorAll('.wt-item')) {
      if (!(item instanceof HTMLElement)) { continue; }
      const hay = item.dataset.search || '';
      const isActive = item.dataset.active === '1';
      const matchesText = query.length === 0 || hay.includes(query);
      const matchesActive = !onlyActive || isActive;
      item.hidden = !(matchesText && matchesActive);
    }
  };
  if (filterInput) { filterInput.addEventListener('input', applyFilter); }
  if (activeOnly) { activeOnly.addEventListener('change', applyFilter); }

  const wtSelect = document.getElementById('wt-select');
  if (wtSelect instanceof HTMLSelectElement) {
    wtSelect.addEventListener('change', () => {
      api.postMessage({
        type: 'action',
        action: 'selectWorktree',
        worktreePath: wtSelect.value,
      });
    });
  }

  const addToggle = document.getElementById('toggle-add-svc');
  const addCancel = document.getElementById('cancel-add-svc');
  const addForm = document.getElementById('add-svc-form');
  if (addToggle && addForm instanceof HTMLFormElement) {
    addToggle.addEventListener('click', () => { addForm.hidden = !addForm.hidden; });
  }
  if (addCancel && addForm instanceof HTMLFormElement) {
    addCancel.addEventListener('click', () => { addForm.hidden = true; });
  }
  if (addForm instanceof HTMLFormElement) {
    addForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const nameEl = document.getElementById('add-name');
      const dirEl = document.getElementById('add-dir');
      const cmdEl = document.getElementById('add-cmd');
      const portEl = document.getElementById('add-port');
      api.postMessage({
        type: 'action',
        action: 'addService',
        worktreePath: addForm.dataset.worktreePath,
        serviceName: nameEl instanceof HTMLInputElement ? nameEl.value : '',
        directory: dirEl instanceof HTMLInputElement ? dirEl.value : '.',
        command: cmdEl instanceof HTMLInputElement ? cmdEl.value : '',
        portVariable: portEl instanceof HTMLInputElement ? portEl.value : 'PORT',
      });
    });
  }

  applyTab();
  applyServiceFilter();

  const wizShell = document.getElementById('setup-wizard');
  if (wizShell instanceof HTMLElement) {
    let wizStep = 1;
    const wizMeta = __WIZARD_JSON__;
    const updateCount = () => {
      const countEl = document.getElementById('wiz-count');
      if (countEl) {
        const checked = wizShell.querySelectorAll('.wiz-cb:checked').length;
        countEl.textContent = checked + ' service(s) selected';
      }
    };
    const collectServices = () => {
      const list = [];
      for (const row of wizShell.querySelectorAll('.wiz-row')) {
        if (!(row instanceof HTMLElement)) { continue; }
        const cb = row.querySelector('.wiz-cb');
        if (!(cb instanceof HTMLInputElement) || !cb.checked) { continue; }
        const idx = Number(row.dataset.wizIdx);
        const base = Number.isFinite(idx) && wizMeta.candidates[idx] ? wizMeta.candidates[idx] : null;
        const cmdEl = row.querySelector('.wiz-cmd');
        const portEl = row.querySelector('.wiz-port');
        list.push({
          name: (base ? base.name : row.dataset.wizCustomName) || '',
          group: base ? base.group : undefined,
          directory: (base ? base.directory : row.dataset.wizCustomDir) || '.',
          command: cmdEl instanceof HTMLInputElement ? cmdEl.value : (base ? base.command : ''),
          portVariable: portEl instanceof HTMLInputElement ? portEl.value : (base ? base.portVariable : 'PORT'),
          portRange: base ? base.portRange : undefined,
          dependsOn: base ? base.dependsOn : [],
        });
      }
      return list.filter((item) => item.name.length > 0 && item.command.length > 0);
    };
    const selectedStrategy = () => {
      const checked = wizShell.querySelector('input[name="wiz-strategy"]:checked');
      return checked instanceof HTMLInputElement ? checked.value : 'auto';
    };
    const setWizStep = (step) => {
      wizStep = step;
      for (const tab of wizShell.querySelectorAll('.wiz-tab[data-wiz-goto]')) {
        if (tab instanceof HTMLElement) {
          tab.classList.toggle('is-active', Number(tab.dataset.wizGoto) === wizStep);
        }
      }
      for (const panel of wizShell.querySelectorAll('.wiz-panel[data-wiz-step]')) {
        if (panel instanceof HTMLElement) {
          panel.hidden = Number(panel.dataset.wizStep) !== wizStep;
        }
      }
      if (wizStep === 3) {
        const revStrat = document.getElementById('wiz-rev-strategy');
        const revSvcs = document.getElementById('wiz-rev-services');
        const adoptEl = document.getElementById('wiz-adopt');
        const adoptText = adoptEl instanceof HTMLInputElement && adoptEl.checked ? ' (adopting existing node_modules)' : '';
        if (revStrat) { revStrat.textContent = selectedStrategy() + adoptText; }
        if (revSvcs) {
          revSvcs.textContent = '';
          const svcs = collectServices();
          if (svcs.length === 0) {
            const emptySpan = document.createElement('span');
            emptySpan.className = 'muted';
            emptySpan.textContent = 'No services selected — go back to Step 1.';
            revSvcs.appendChild(emptySpan);
          } else {
            for (const s of svcs) {
              const tag = document.createElement('span');
              tag.className = 'port-tag';
              tag.textContent = s.name + ' (' + s.command + ')';
              revSvcs.appendChild(tag);
            }
          }
        }
      }
    };
    wizShell.addEventListener('click', (event) => {
      const gotoBtn = event.target instanceof Element ? event.target.closest('[data-wiz-goto]') : null;
      if (gotoBtn instanceof HTMLElement && gotoBtn.dataset.wizGoto) {
        setWizStep(Number(gotoBtn.dataset.wizGoto));
        return;
      }
      const presetBtn = event.target instanceof Element ? event.target.closest('[data-wiz-preset]') : null;
      if (presetBtn instanceof HTMLElement && presetBtn.dataset.wizPreset) {
        const mode = presetBtn.dataset.wizPreset;
        for (const row of wizShell.querySelectorAll('.wiz-row')) {
          if (!(row instanceof HTMLElement)) { continue; }
          const idx = Number(row.dataset.wizIdx);
          const cand = Number.isFinite(idx) ? wizMeta.candidates[idx] : undefined;
          const cb = row.querySelector('.wiz-cb');
          if (cb instanceof HTMLInputElement) {
            if (mode === 'all') { cb.checked = true; }
            else if (mode === 'none') { cb.checked = false; }
            else { cb.checked = cand ? Boolean(cand.selected) : true; }
          }
        }
        updateCount();
        return;
      }
      const finishBtn = event.target instanceof Element ? event.target.closest('[data-wiz-finish]') : null;
      if (finishBtn instanceof HTMLElement && finishBtn.dataset.wizFinish) {
        const adoptEl = document.getElementById('wiz-adopt');
        api.postMessage({
          type: 'action',
          action: 'completeWizard',
          worktreePath: wizShell.dataset.worktreePath,
          dependencyStrategy: selectedStrategy(),
          adoptExisting: adoptEl instanceof HTMLInputElement ? adoptEl.checked : false,
          launchMode: finishBtn.dataset.wizFinish,
          services: collectServices(),
        });
      }
    });
    wizShell.addEventListener('change', (event) => {
      if (event.target instanceof HTMLInputElement && event.target.classList.contains('wiz-cb')) {
        updateCount();
      }
      if (event.target instanceof HTMLInputElement && event.target.name === 'wiz-strategy') {
        for (const card of wizShell.querySelectorAll('.strategy-card')) {
          const input = card.querySelector('input[name="wiz-strategy"]');
          card.classList.toggle('is-selected', input instanceof HTMLInputElement && input.checked);
        }
      }
    });
    const wizSearch = document.getElementById('wiz-search');
    if (wizSearch instanceof HTMLInputElement) {
      wizSearch.addEventListener('input', () => {
        const q = wizSearch.value.trim().toLowerCase();
        for (const row of wizShell.querySelectorAll('.wiz-row')) {
          if (row instanceof HTMLElement) {
            row.hidden = q.length > 0 && !(row.dataset.wizSearch || '').includes(q);
          }
        }
      });
    }
    const addCustomBtn = document.getElementById('wiz-add-custom');
    const wizList = document.getElementById('wiz-list');
    if (addCustomBtn && wizList) {
      addCustomBtn.addEventListener('click', () => {
        const nEl = document.getElementById('wiz-custom-name');
        const dEl = document.getElementById('wiz-custom-dir');
        const cEl = document.getElementById('wiz-custom-cmd');
        const name = nEl instanceof HTMLInputElement ? nEl.value.trim() : '';
        const dir = (dEl instanceof HTMLInputElement ? dEl.value.trim() : '') || '.';
        const cmd = cEl instanceof HTMLInputElement ? cEl.value.trim() : '';
        if (!name || !cmd) { return; }
        const row = document.createElement('div');
        row.className = 'wiz-row';
        row.dataset.wizCustomName = name;
        row.dataset.wizCustomDir = dir;
        row.dataset.wizSearch = (name + ' ' + dir + ' ' + cmd).toLowerCase();
        const label = document.createElement('label');
        label.className = 'wiz-check';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'wiz-cb';
        cb.checked = true;
        const titleWrap = document.createElement('span');
        titleWrap.className = 'wiz-svc-title';
        const strong = document.createElement('strong');
        strong.textContent = name;
        const dirChip = document.createElement('span');
        dirChip.className = 'chip-dir';
        dirChip.textContent = dir;
        titleWrap.append(strong, dirChip);
        label.append(cb, titleWrap);
        const inputs = document.createElement('div');
        inputs.className = 'wiz-inputs';
        const cmdIn = document.createElement('input');
        cmdIn.type = 'text';
        cmdIn.className = 'wiz-cmd';
        cmdIn.value = cmd;
        const portIn = document.createElement('input');
        portIn.type = 'text';
        portIn.className = 'wiz-port';
        portIn.value = 'PORT';
        inputs.append(cmdIn, portIn);
        row.append(label, inputs);
        wizList.appendChild(row);
        if (nEl instanceof HTMLInputElement) { nEl.value = ''; }
        if (cEl instanceof HTMLInputElement) { cEl.value = ''; }
        updateCount();
      });
    }
    setWizStep(1);
  }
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
  const groupingMode = state.groupingMode ?? 'auto';
  const pinnedSet = new Set(state.pinnedServices ?? []);
  const totalRunning = state.worktrees.reduce((sum, view) => sum + view.runningCount, 0);
  const summaryText =
    state.worktrees.length === 0
      ? 'No repository detected'
      : `${state.worktrees.length} worktree(s) · ${totalRunning} running`;

  const selectedView =
    state.worktrees.find((view) => view.path === state.selectedWorktreePath) ??
    state.worktrees.find((view) => view.isCurrent) ??
    state.worktrees[0];

  const wizard = state.wizard ?? null;
  const wizardJson = JSON.stringify(
    wizard === null
      ? { candidates: [] }
      : {
          candidates: wizard.candidates.map((c) => ({
            name: c.name,
            group: c.group,
            directory: c.directory,
            command: c.command,
            portVariable: c.portVariable,
            portRange: c.portRange,
            dependsOn: c.dependsOn,
            selected: c.selected,
          })),
        },
  ).replace(/</g, '\\u003c');
  const renderedScript = SCRIPT.replace('__WIZARD_JSON__', wizardJson);

  const mainContent =
    wizard !== null
      ? renderSetupWizard(wizard)
      : selectedView === undefined
        ? '<p class="empty">No worktrees found. Run "Discover Worktrees" after opening a Git repository folder.</p>'
        : `${renderKpiStrip(state.worktrees, selectedView, totalRunning)}
${renderActiveBanner(state.worktrees)}
${renderCompactSwitcher(state.worktrees, selectedView.path)}
<div class="workspace-layout">
<aside class="rail">
  <div class="rail-controls">
    <input id="wt-filter" type="search" placeholder="Filter branches..." />
    <label class="filter-label"><input id="wt-active-only" type="checkbox" /> Prepared / active only</label>
  </div>
  <div class="rail-list">
    ${state.worktrees.map((view) => renderRailItem(view, view.path === selectedView.path)).join('\n')}
  </div>
</aside>
<main class="workspace-main">
  ${renderSelectedWorkspace(selectedView, state.worktrees, groupingMode, pinnedSet)}
</main>
</div>`;

  const wizardBtn =
    wizard !== null || selectedView === undefined
      ? ''
      : actionButton('Setup Wizard', 'setupWizard', selectedView.path, {
          variant: 'secondary',
          icon: 'wand',
          title: 'Launch guided 3-step setup dialog',
        });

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
<header class="topbar">
<div class="topbar-title">
<span class="logo-badge">BD</span>
<div>
<h1>Branchdock</h1>
<span class="subtitle">${escapeHtml(summaryText)}</span>
</div>
</div>
<div class="toolbar-actions">
${wizardBtn}
<button type="button" class="btn btn-secondary" data-action="refresh">${ICONS.refresh}<span>Refresh</span></button>
<button type="button" class="btn btn-ghost" data-action="clean">${ICONS.trash}<span>Clean Stale</span></button>
</div>
</header>
${mainContent}
${renderLogView(logView)}
<script nonce="${nonce}">${renderedScript}</script>
</body>
</html>
`;
}
