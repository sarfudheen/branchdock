import {
  groupServices,
  type DashboardState,
  type LogView,
  type ServiceGroupingMode,
  type ServiceView,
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

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'link' | 'star';

function actionButton(
  label: string,
  action: string,
  worktreePath: string | undefined,
  options: {
    serviceName?: string;
    serviceNames?: readonly string[];
    variant?: ButtonVariant;
    size?: 'sm' | 'md';
    active?: boolean;
    title?: string;
  } = {},
): string {
  const variant = options.variant ?? 'secondary';
  const sizeClass = options.size === 'sm' ? ' btn-sm' : '';
  const activeClass = options.active ? ' is-active' : '';
  const pathAttribute =
    worktreePath === undefined ? '' : ` data-worktree-path="${escapeHtml(worktreePath)}"`;
  const serviceAttribute =
    options.serviceName === undefined
      ? ''
      : ` data-service-name="${escapeHtml(options.serviceName)}"`;
  const namesAttribute =
    options.serviceNames === undefined || options.serviceNames.length === 0
      ? ''
      : ` data-service-names="${escapeHtml(options.serviceNames.join(','))}"`;
  const titleAttribute =
    options.title === undefined ? '' : ` title="${escapeHtml(options.title)}"`;
  return `<button type="button" class="btn btn-${variant}${sizeClass}${activeClass}" data-action="${escapeHtml(action)}"${pathAttribute}${serviceAttribute}${namesAttribute}${titleAttribute}>${escapeHtml(label)}</button>`;
}

function serviceStatusPill(service: ServiceView): string {
  if (service.runtime === 'running') {
    if (service.healthy) {
      return '<span class="status status-ok"><span class="dot"></span>running · healthy</span>';
    }
    return `<span class="status status-warn"><span class="dot"></span>running · ${escapeHtml(service.health)}</span>`;
  }
  if (service.runtime === 'failed') {
    return '<span class="status status-err"><span class="dot"></span>failed</span>';
  }
  if (service.runtime === 'starting' || service.runtime === 'stopping') {
    return `<span class="status status-warn"><span class="dot"></span>${escapeHtml(service.runtime)}</span>`;
  }
  return `<span class="status status-muted"><span class="dot"></span>${escapeHtml(service.runtime)}</span>`;
}

function renderEndpoint(view: WorktreeView, service: ServiceView): string {
  const firstUrl = service.urls[0];
  if (service.runtime === 'running' && firstUrl !== undefined) {
    return actionButton(`${firstUrl} ↗`, 'open', view.path, {
      serviceName: service.name,
      variant: 'link',
      title: `Open ${firstUrl} in browser`,
    });
  }
  if (service.port !== null) {
    return `<span class="port-chip">:${service.port}</span>`;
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
  const editBtn = actionButton('✎', 'editCommand', view.path, {
    serviceName: service.name,
    variant: 'ghost',
    size: 'sm',
    title: 'Edit service command',
  });
  const primary = isActive
    ? actionButton('Stop', 'stop', view.path, {
        serviceName: service.name,
        variant: 'secondary',
        size: 'sm',
      })
    : actionButton('Start', 'start', view.path, {
        serviceName: service.name,
        variant: 'primary',
        size: 'sm',
      });
  const terminal = actionButton('Terminal', 'openTerminal', view.path, {
    serviceName: service.name,
    variant: 'secondary',
    size: 'sm',
    title: 'Follow live output in VS Code Terminal',
  });
  const logs = actionButton('Logs', 'logs', view.path, {
    serviceName: service.name,
    variant: 'ghost',
    size: 'sm',
    title: 'View log tail below',
  });
  const dirTag =
    service.directory === '.'
      ? ''
      : `<span class="svc-dir">${escapeHtml(service.directory)}</span>`;
  const errorBox =
    service.lastError === null
      ? ''
      : `<div class="inline-error">${escapeHtml(service.lastError)}</div>`;

  return `<div class="svc-item${service.runtime === 'failed' ? ' svc-failed' : ''}">
<div class="svc-row">
  <div class="svc-main">
    ${pinBtn}
    <div class="svc-meta">
      <div class="svc-title">
        <span class="svc-name">${escapeHtml(service.name)}</span>
        ${dirTag}
      </div>
      <div class="svc-cmd"><code>${escapeHtml(service.command)}</code>${editBtn}</div>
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

function renderServicesArea(
  view: WorktreeView,
  groupingMode: ServiceGroupingMode,
  pinnedSet: ReadonlySet<string>,
): string {
  if (view.services.length === 0) {
    if (view.preparationStatus === 'discovered') {
      return `<section class="setup-guide">
<div class="setup-guide-head">
  <div>
    <strong>Get Started with ${escapeHtml(view.branch ?? view.path)}</strong>
    <p class="muted-sm">New worktrees start isolated with their own ports, env, and terminal logs — never tracked by Git.</p>
  </div>
</div>
<div class="setup-steps">
  <div class="setup-step">
    <span class="step-num">1</span>
    <div class="step-body"><strong>Scan &amp; Pick Services</strong><span>Choose only the scripts you actually run (skip unused monorepo scripts).</span></div>
    ${actionButton('Setup Wizard', 'setupWizard', view.path, { variant: 'primary', size: 'sm' })}
  </div>
  <div class="setup-step">
    <span class="step-num">2</span>
    <div class="step-body"><strong>Dependencies &amp; Ports</strong><span>Links/installs <code>node_modules</code> and saves shared config to <code>.git/branchdock/config.json</code>.</span></div>
  </div>
  <div class="setup-step">
    <span class="step-num">3</span>
    <div class="step-body"><strong>Launch &amp; Built-in Logs</strong><span>Starts services and streams output into VS Code's Terminal tabs.</span></div>
    ${actionButton('▶ Setup & Start', 'prepareAndStart', view.path, { variant: 'secondary', size: 'sm' })}
  </div>
</div>
</section>`;
    }
    return `<div class="empty-box"><span>No services detected automatically.</span> ${actionButton('Setup Wizard', 'setupWizard', view.path, { variant: 'primary', size: 'sm' })} ${actionButton('Edit Config', 'createConfig', view.path, { variant: 'secondary', size: 'sm' })}</div>`;
  }

  const pinnedServices = view.services.filter((service) => pinnedSet.has(service.name));
  const stackSection =
    pinnedServices.length > 0
      ? `<section class="stack-section">
<div class="section-head"><span class="section-title">★ My Stack</span><span class="pill pill-muted">${pinnedServices.length} pinned</span></div>
<div class="svc-list">${pinnedServices.map((service) => renderServiceRow(view, service, pinnedSet)).join('\n')}</div>
</section>`
      : view.services.length > 4
        ? `<div class="stack-tip">Tip: Click <strong>☆</strong> on the services you run daily (e.g. backend + frontend) to pin them into <strong>My Stack</strong> instead of scrolling all ${view.services.length} scripts.</div>`
        : '';

  const items = groupServices(view.services, groupingMode);
  const hasGroups = items.some((item) => item.kind === 'group');
  if (!hasGroups) {
    return `${stackSection}
<section class="all-section">
<div class="section-head"><span class="section-title">Services</span><span class="pill pill-muted">${view.services.length}</span></div>
<div class="svc-list">${view.services.map((service) => renderServiceRow(view, service, pinnedSet)).join('\n')}</div>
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
          ? `${actionButton('Start Group', 'start', view.path, { serviceNames: names, variant: 'ghost', size: 'sm' })} ${actionButton('Stop Group', 'stop', view.path, { serviceNames: names, variant: 'secondary', size: 'sm' })}`
          : `${actionButton('Start Group', 'start', view.path, { serviceNames: names, variant: 'secondary', size: 'sm' })} ${actionButton('Stop Group', 'stop', view.path, { serviceNames: names, variant: 'ghost', size: 'sm' })}`;
      blocks.push(`<details class="service-group"${openAttr}>
<summary><span class="group-title">${escapeHtml(item.group)}</span> <span class="pill ${running > 0 ? 'pill-ok' : 'pill-muted'}">${running}/${item.services.length} running</span> <span class="group-actions">${groupAction}</span></summary>
<div class="svc-list">${item.services.map((service) => renderServiceRow(view, service, pinnedSet)).join('\n')}</div>
</details>`);
    }
  }
  flushUngrouped();

  return `${stackSection}
<section class="all-section">
<div class="section-head"><span class="section-title">All Discovered Services</span><span class="pill pill-muted">${view.services.length}</span></div>
${blocks.join('\n')}
</section>`;
}

function renderWorkspaceActions(view: WorktreeView, pinnedSet: ReadonlySet<string>): string {
  if (view.preparationStatus === 'discovered') {
    return [
      actionButton('Setup Wizard', 'setupWizard', view.path, {
        variant: 'primary',
        title: 'Guided 3-step service & dependency setup dialog',
      }),
      actionButton('▶ Quick Start', 'prepareAndStart', view.path, { variant: 'secondary' }),
      actionButton('Shell', 'openWorktreeTerminal', view.path, { variant: 'ghost' }),
      actionButton('Config File', 'createConfig', view.path, {
        variant: 'ghost',
        title: 'Edit shared repository config (not tracked by Git)',
      }),
    ].join(' ');
  }

  const pinnedInView = view.services.filter((service) => pinnedSet.has(service.name));
  const buttons: string[] = [];

  if (pinnedInView.length > 0) {
    buttons.push(
      actionButton(`▶ Start My Stack (${pinnedInView.length})`, 'startStack', view.path, {
        variant: 'primary',
      }),
    );
  } else if (view.serviceCount > 4) {
    buttons.push(
      actionButton('▶ Choose & Start...', 'startStack', view.path, {
        variant: 'primary',
        title: 'Pick which services to run and save as My Stack',
      }),
    );
  } else if (view.runningCount < view.serviceCount || view.serviceCount === 0) {
    buttons.push(actionButton('▶ Start All', 'start', view.path, { variant: 'primary' }));
  }

  if (view.runningCount > 0) {
    buttons.push(
      actionButton(`■ Stop Running (${view.runningCount})`, 'stop', view.path, {
        variant: 'secondary',
      }),
    );
  } else if (pinnedInView.length === 0 && view.serviceCount <= 4 && view.serviceCount > 0) {
    buttons.push(actionButton('Stop', 'stop', view.path, { variant: 'ghost' }));
  }

  if (view.serviceCount > 0 && view.runningCount > 0) {
    buttons.push(actionButton('Restart', 'restart', view.path, { variant: 'secondary' }));
  } else if (view.serviceCount > 0 && view.serviceCount <= 4) {
    buttons.push(actionButton('Restart', 'restart', view.path, { variant: 'ghost' }));
  }

  buttons.push(
    actionButton('Shell', 'openWorktreeTerminal', view.path, { variant: 'secondary' }),
    actionButton('Setup Wizard', 'setupWizard', view.path, {
      variant: 'secondary',
      title: 'Re-run guided service & dependency setup dialog',
    }),
    actionButton('Config File', 'createConfig', view.path, {
      variant: 'ghost',
      title: 'Edit shared repository config (not tracked by Git)',
    }),
    actionButton('Re-prepare', 'prepare', view.path, {
      variant: 'ghost',
      title: 'Re-sync dependencies, .env files, and ports',
    }),
  );
  return buttons.join(' ');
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
<label for="wt-select">Worktree</label>
<select id="wt-select">${options}</select>
</div>`;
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
        ? `${view.runningCount}/${view.serviceCount}`
        : view.preparationStatus;
  const search = `${view.branch ?? ''} ${view.path}`.toLowerCase();
  const active =
    view.isCurrent || view.runningCount > 0 || view.preparationStatus === 'ready' ? '1' : '0';
  const title = escapeHtml(view.branch ?? view.path);
  return `<button type="button" class="wt-item${isSelected ? ' is-selected' : ''}" data-action="selectWorktree" data-worktree-path="${escapeHtml(view.path)}" data-search="${escapeHtml(search)}" data-active="${active}">
  <span class="wt-dot ${dotClass}"></span>
  <span class="wt-info">
    <span class="wt-name">${title}</span>
    <span class="wt-sub">${view.isCurrent ? '<span class="tag-current">current</span> ' : ''}${escapeHtml(countText)}</span>
  </span>
</button>`;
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
          ? actionButton(`${url} ↗`, 'open', view.path, {
              serviceName: service.name,
              variant: 'link',
              size: 'sm',
            })
          : service.port !== null
            ? `<span class="port-chip">:${service.port}</span>`
            : '';
      const stop = actionButton('■', 'stop', view.path, {
        serviceName: service.name,
        variant: 'ghost',
        size: 'sm',
        title: `Stop ${service.name}`,
      });
      return `<span class="active-chip"><span class="dot dot-ok"></span><strong>${branch}</strong> / ${escapeHtml(service.name)} ${endpoint}${stop}</span>`;
    })
    .join('');
  return `<div class="active-strip"><span class="active-label">Running now</span><div class="active-chips">${chips}</div></div>`;
}

function renderSelectedWorkspace(
  view: WorktreeView,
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
            ? `<div class="actions">${actionButton('Use Existing node_modules & Start', 'adoptPrepareAndStart', view.path, { variant: 'primary' })} ${actionButton('Replace node_modules & Start', 'forcePrepareAndStart', view.path, { variant: 'secondary' })}</div>`
            : ''
        }</div>`;

  const title = escapeHtml(view.branch ?? view.path);
  return `<section class="workspace-card" data-worktree-path="${escapeHtml(view.path)}">
<div class="ws-header">
  <div class="ws-title-row"><h2>${title}</h2><span class="badges">${badges}</span></div>
  <p class="path">${subtitle}</p>
  <div class="actions">${renderWorkspaceActions(view, pinnedSet)}</div>
</div>
${recovery}
${renderServicesArea(view, groupingMode, pinnedSet)}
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
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size, 13px); color: var(--vscode-foreground); padding: 12px 18px 28px; margin: 0; }
.topbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 10px; padding-bottom: 10px; border-bottom: 1px solid var(--vscode-panel-border); }
.topbar-title { display: flex; align-items: baseline; gap: 10px; }
.topbar h1 { font-size: 1.3em; font-weight: 600; margin: 0; }
.subtitle { margin: 0; font-size: 0.88em; color: var(--vscode-descriptionForeground); }
.toolbar-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.help-panel { border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 8px 12px; margin-bottom: 10px; background: var(--vscode-textBlockQuote-background, rgba(128,128,128,0.08)); font-size: 0.9em; }
.help-panel summary { cursor: pointer; font-weight: 600; }
.help-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin-top: 8px; }
.help-item strong { display: block; margin-bottom: 2px; }
.help-item span { color: var(--vscode-descriptionForeground); line-height: 1.4; }
.active-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 6px; border: 1px solid rgba(46, 160, 67, 0.35); background: rgba(46, 160, 67, 0.08); margin-bottom: 12px; }
.active-label { font-size: 0.82em; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--vscode-testing-iconPassed, #3fb950); }
.active-chips { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.active-chip { display: inline-flex; align-items: center; gap: 6px; padding: 2px 8px; border-radius: 999px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); font-size: 0.88em; white-space: nowrap; }
.workspace-layout { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: 14px; align-items: start; }
.compact-switcher { display: none; align-items: center; gap: 8px; margin-bottom: 10px; }
.compact-switcher label { font-size: 0.85em; font-weight: 600; color: var(--vscode-descriptionForeground); white-space: nowrap; }
.compact-switcher select { flex: 1 1 auto; min-width: 0; background: var(--vscode-dropdown-background, var(--vscode-input-background)); color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground)); border: 1px solid var(--vscode-dropdown-border, var(--vscode-panel-border)); padding: 5px 8px; border-radius: 4px; font-family: inherit; font-size: 0.92em; }
@media (max-width: 920px) {
  .workspace-layout { grid-template-columns: 1fr; }
  .rail { display: none; }
  .compact-switcher { display: flex; }
}
.setup-guide { border: 1px solid var(--vscode-focusBorder); border-radius: 6px; padding: 12px 14px; background: rgba(55, 148, 255, 0.05); margin-top: 6px; }
.setup-guide-head strong { font-size: 1.02em; }
.muted-sm { margin: 3px 0 10px; font-size: 0.86em; color: var(--vscode-descriptionForeground); }
.setup-steps { display: flex; flex-direction: column; gap: 8px; }
.setup-step { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 5px; border: 1px solid var(--vscode-panel-border); background: var(--vscode-editor-background); flex-wrap: wrap; }
.step-num { width: 22px; height: 22px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 0.82em; font-weight: 700; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); flex-shrink: 0; }
.step-body { flex: 1 1 200px; display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.step-body strong { font-size: 0.92em; }
.step-body span { font-size: 0.83em; color: var(--vscode-descriptionForeground); }
.rail { border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 10px; background: var(--vscode-sideBar-background, transparent); }
.rail-controls { display: flex; flex-direction: column; gap: 6px; margin-bottom: 8px; }
.rail-controls input[type="search"] { width: 100%; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); padding: 5px 8px; border-radius: 4px; font-size: 0.9em; }
.filter-label { display: inline-flex; align-items: center; gap: 6px; font-size: 0.85em; color: var(--vscode-descriptionForeground); cursor: pointer; user-select: none; }
.rail-list { display: flex; flex-direction: column; gap: 3px; max-height: 68vh; overflow-y: auto; }
.wt-item { width: 100%; text-align: left; display: flex; align-items: flex-start; gap: 8px; padding: 7px 8px; border-radius: 5px; border: 1px solid transparent; background: transparent; color: var(--vscode-foreground); cursor: pointer; font-family: inherit; }
.wt-item:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.12)); }
.wt-item.is-selected { background: var(--vscode-list-activeSelectionBackground, rgba(55,148,255,0.18)); border-color: var(--vscode-focusBorder); }
.wt-dot { width: 8px; height: 8px; border-radius: 50%; margin-top: 5px; flex-shrink: 0; }
.dot-ok, .status-ok .dot { background: var(--vscode-testing-iconPassed, #3fb950); }
.dot-err, .status-err .dot { background: var(--vscode-errorForeground, #f85149); }
.dot-ready { background: var(--vscode-textLink-foreground, #3794ff); }
.dot-muted, .status-muted .dot { background: var(--vscode-descriptionForeground); opacity: 0.65; }
.status-warn .dot { background: var(--vscode-editorWarning-foreground, #d29922); }
.wt-info { display: flex; flex-direction: column; min-width: 0; gap: 2px; }
.wt-name { font-weight: 500; font-size: 0.94em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wt-sub { font-size: 0.8em; color: var(--vscode-descriptionForeground); }
.tag-current { color: var(--vscode-textLink-foreground, #3794ff); font-weight: 600; }
.workspace-card { border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 14px 16px; background: var(--vscode-editor-background); min-width: 0; }
.ws-header { padding-bottom: 10px; border-bottom: 1px solid var(--vscode-panel-border); margin-bottom: 12px; }
.ws-title-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 4px; }
.ws-title-row h2 { margin: 0; font-size: 1.18em; font-weight: 600; }
.badges { display: inline-flex; flex-wrap: wrap; gap: 5px; align-items: center; }
.pill { display: inline-flex; align-items: center; padding: 1px 8px; border-radius: 999px; font-size: 0.78em; font-weight: 500; }
.pill-accent { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.pill-muted { background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.18)); color: var(--vscode-descriptionForeground); }
.pill-ok { background: rgba(46, 160, 67, 0.18); color: var(--vscode-testing-iconPassed, #3fb950); }
.pill-warn { background: rgba(210, 153, 34, 0.2); color: var(--vscode-editorWarning-foreground, #d29922); }
.pill-err { background: rgba(248, 81, 73, 0.18); color: var(--vscode-errorForeground, #f85149); }
.path { margin: 0 0 8px; font-size: 0.84em; font-family: var(--vscode-editor-font-family); color: var(--vscode-descriptionForeground); word-break: break-all; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; }
.btn { border: 1px solid transparent; border-radius: 4px; padding: 4px 11px; font-size: 0.9em; font-family: inherit; cursor: pointer; line-height: 1.35; white-space: nowrap; }
.btn-sm { padding: 2px 8px; font-size: 0.84em; }
.btn-primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.btn-primary:hover { background: var(--vscode-button-hoverBackground); }
.btn-secondary { background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.2)); color: var(--vscode-button-secondaryForeground, var(--vscode-foreground)); border-color: var(--vscode-panel-border); }
.btn-secondary:hover { background: var(--vscode-button-secondaryHoverBackground, rgba(128,128,128,0.32)); }
.btn-ghost { background: transparent; color: var(--vscode-descriptionForeground); border-color: transparent; }
.btn-ghost:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.16)); color: var(--vscode-foreground); }
.btn-star { background: transparent; color: var(--vscode-descriptionForeground); padding: 1px 5px; font-size: 1.05em; line-height: 1; border: none; }
.btn-star.is-active { color: var(--vscode-editorWarning-foreground, #e3b341); }
.btn-star:hover { color: var(--vscode-editorWarning-foreground, #e3b341); }
.btn-link { background: transparent; color: var(--vscode-textLink-foreground, #3794ff); padding: 0; border: none; font-family: var(--vscode-editor-font-family); font-size: 0.88em; text-decoration: underline; white-space: nowrap; }
.btn-link:hover { color: var(--vscode-textLink-activeForeground, #3794ff); }
.stack-section { border: 1px solid rgba(227, 179, 65, 0.35); border-radius: 6px; padding: 8px 12px; margin-bottom: 12px; background: rgba(227, 179, 65, 0.05); }
.stack-tip { font-size: 0.88em; color: var(--vscode-descriptionForeground); padding: 7px 10px; border: 1px dashed var(--vscode-panel-border); border-radius: 5px; margin-bottom: 10px; }
.section-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.section-title { font-size: 0.86em; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--vscode-descriptionForeground); }
.service-group { border: 1px solid var(--vscode-panel-border); border-radius: 5px; padding: 6px 10px; margin: 7px 0; }
.service-group summary { cursor: pointer; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 2px 0; }
.group-title { font-weight: 600; }
.group-actions { margin-left: auto; display: inline-flex; gap: 6px; }
.svc-list { display: flex; flex-direction: column; }
.svc-item { border-top: 1px solid var(--vscode-panel-border); padding: 7px 2px; }
.svc-list > .svc-item:first-child { border-top: none; }
.svc-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
.svc-main { display: flex; align-items: flex-start; gap: 6px; min-width: 180px; flex: 1 1 240px; }
.svc-meta { min-width: 0; }
.svc-title { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; }
.svc-name { font-weight: 600; }
.svc-dir { font-size: 0.82em; color: var(--vscode-descriptionForeground); font-family: var(--vscode-editor-font-family); }
.svc-cmd { display: flex; align-items: center; gap: 4px; font-size: 0.82em; color: var(--vscode-descriptionForeground); margin-top: 1px; }
.svc-cmd code { font-family: var(--vscode-editor-font-family); word-break: break-all; }
.svc-state { display: flex; align-items: center; gap: 10px; flex-wrap: nowrap; white-space: nowrap; }
.svc-actions { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.status { display: inline-flex; align-items: center; gap: 6px; font-size: 0.88em; white-space: nowrap; }
.dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }
.status-ok { color: var(--vscode-testing-iconPassed, #3fb950); }
.status-warn { color: var(--vscode-editorWarning-foreground, #d29922); }
.status-err { color: var(--vscode-errorForeground, #f85149); }
.status-muted { color: var(--vscode-descriptionForeground); }
.port-chip { font-family: var(--vscode-editor-font-family); font-size: 0.86em; color: var(--vscode-descriptionForeground); }
.muted { color: var(--vscode-descriptionForeground); }
.error-box { border-left: 3px solid var(--vscode-errorForeground, #f85149); background: rgba(248, 81, 73, 0.08); padding: 8px 10px; border-radius: 0 4px 4px 0; margin: 8px 0 10px; }
.error { color: var(--vscode-errorForeground, #f85149); white-space: pre-wrap; margin: 0; font-size: 0.9em; }
.inline-error { margin-top: 6px; margin-left: 26px; color: var(--vscode-errorForeground, #f85149); background: rgba(248, 81, 73, 0.08); border-left: 2px solid var(--vscode-errorForeground, #f85149); padding: 5px 8px; font-family: var(--vscode-editor-font-family); font-size: 0.84em; white-space: pre-wrap; word-break: break-word; border-radius: 0 4px 4px 0; }
.empty { color: var(--vscode-descriptionForeground); font-size: 0.92em; margin: 8px 0; }
.empty-box { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; color: var(--vscode-descriptionForeground); font-size: 0.92em; padding: 8px 0; }
.panel { border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 12px 14px; margin-top: 12px; }
.panel h2 { font-size: 1em; margin: 0 0 8px; }
pre { white-space: pre-wrap; word-break: break-word; max-height: 300px; overflow: auto; padding: 10px; border-radius: 4px; background: var(--vscode-textCodeBlock-background); margin: 0; font-family: var(--vscode-editor-font-family); font-size: 0.88em; }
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
      serviceNames: target.dataset.serviceNames,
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
  const groupingLabel = groupingMode === 'none' ? 'Grouping: Off' : 'Grouping: Auto';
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

  const mainContent =
    selectedView === undefined
      ? '<p class="empty">No worktrees found. Run "Discover Worktrees" after opening a Git repository folder.</p>'
      : `${renderCompactSwitcher(state.worktrees, selectedView.path)}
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
  ${renderSelectedWorkspace(selectedView, groupingMode, pinnedSet)}
</main>
</div>`;

  const wizardBtn =
    selectedView === undefined
      ? ''
      : actionButton('Setup Wizard', 'setupWizard', selectedView.path, {
          variant: 'secondary',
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
<h1>Branchdock</h1>
<span class="subtitle">${escapeHtml(summaryText)}</span>
</div>
<div class="toolbar-actions">
${wizardBtn}
<button type="button" class="btn btn-secondary" data-action="refresh">Refresh</button>
<button type="button" class="btn btn-secondary" data-action="toggleGrouping">${escapeHtml(groupingLabel)}</button>
<button type="button" class="btn btn-ghost" data-action="clean">Clean Stale</button>
</div>
</header>
<details class="help-panel">
<summary>Quick Help &amp; Workflow</summary>
<div class="help-grid">
<div class="help-item"><strong>1. Pick Your Stack (★)</strong><span>Click <b>☆</b> on the services you actually run (e.g. backend + frontend). <b>Start My Stack</b> launches just those on isolated ports.</span></div>
<div class="help-item"><strong>2. Zero-Noise Config</strong><span>Click <b>✎</b> on any command or <b>Config</b> to edit <code>.git/branchdock/config.json</code> — shared across all worktrees and ignored by Git.</span></div>
<div class="help-item"><strong>3. Built-in Terminal &amp; Browser</strong><span>Logs stream inside VS Code's integrated Terminal (<b>Terminal</b>). Click a running <code>http://localhost:... ↗</code> link to open your app.</span></div>
</div>
</details>
${renderActiveBanner(state.worktrees)}
${mainContent}
${renderLogView(logView)}
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>
`;
}
