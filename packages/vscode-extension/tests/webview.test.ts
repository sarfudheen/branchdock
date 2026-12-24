import { describe, expect, it } from 'vitest';
import type { DashboardState, LogView, WorktreeView } from '../src/model.js';
import { escapeHtml, renderDashboardHtml } from '../src/webview.js';

function view(overrides: Partial<WorktreeView> = {}): WorktreeView {
  return {
    path: '/repo/agent',
    branch: 'feature/agent',
    isMain: false,
    isDetached: false,
    isPrunable: false,
    preparationStatus: 'ready',
    dependencyStrategy: 'symlink',
    dependencyRationale: 'lockfile fingerprints match',
    lastError: null,
    services: [
      {
        name: 'web',
        directory: '.',
        command: 'node server.mjs',
        dependsOn: ['api'],
        runtime: 'running',
        health: 'healthy',
        healthy: true,
        port: 4200,
        portVariable: 'PORT',
        urls: ['http://localhost:4200'],
        logFile: '/repo/.git/branchdock/logs/wt_1/web.log',
        lastError: null,
      },
      {
        name: 'worker',
        directory: '.',
        command: 'node worker.mjs',
        dependsOn: [],
        runtime: 'stopped',
        health: 'unknown',
        healthy: false,
        port: 4300,
        portVariable: 'WORKER_PORT',
        urls: [],
        logFile: '/repo/.git/branchdock/logs/wt_1/worker.log',
        lastError: null,
      },
    ],
    runningCount: 1,
    serviceCount: 2,
    stale: false,
    statusError: null,
    ...overrides,
  };
}

const options = { nonce: 'nonce123', cspSource: 'vscode-webview://test' };

describe('dashboard webview HTML', () => {
  it('escapes HTML characters', () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  });

  it('renders escaped worktree cards, actions, ports, URLs, and a CSP nonce', () => {
    const hostile = view({
      path: '/repo/<img src=x onerror=alert(1)>',
      branch: '<script>alert(1)</script>',
      services: [
        {
          ...view().services[0]!,
          name: '<b>web</b>',
          urls: ['http://localhost:4200/?x="y"'],
        },
      ],
      serviceCount: 1,
      runningCount: 1,
    });
    const state: DashboardState = { worktrees: [hostile] };
    const html = renderDashboardHtml(state, options);

    expect(html).toContain('Setup &amp; Help');
    expect(html).toContain('.git/branchdock/config.json');
    expect(html).toContain('Content-Security-Policy');
    expect(html).toContain('script-src &#39;nonce-nonce123&#39;');
    expect(html).toContain('<script nonce="nonce123">');
    expect(html).not.toContain("'unsafe-eval'");
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<b>web</b>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&lt;b&gt;web&lt;/b&gt;');

    for (const action of ['prepare', 'stop', 'restart', 'createConfig', 'openWorktreeTerminal']) {
      expect(html).toContain(`data-action="${action}"`);
    }
    expect(html).not.toContain('data-action="start"');
    expect(html).toContain('data-action="open"');
    expect(html).toContain('data-service-name="&lt;b&gt;web&lt;/b&gt;"');
    expect(html).toContain('http://localhost:4200/?x=&quot;y&quot;');
    expect(html).toContain('1/1 running');
    expect(html).toContain('symlink');
  });

  it('renders an empty state, hides log panel by default, and renders log content safely', () => {
    const empty = renderDashboardHtml({ worktrees: [] }, options);
    expect(empty).toContain('No worktrees found.');
    expect(empty).toContain('data-action="refresh"');
    expect(empty).toContain('data-action="clean"');
    expect(empty).toContain('<section id="log-panel" class="panel" hidden>');

    const logView: LogView = {
      worktreePath: '/repo/agent',
      serviceName: 'web',
      text: 'line 1\n<script>alert(1)</script>',
      error: null,
    };
    const withLogs = renderDashboardHtml({ worktrees: [view()] }, options, logView);
    expect(withLogs).toContain('Logs: web (/repo/agent)');
    expect(withLogs).not.toContain('<script>alert(1)</script>');
    expect(withLogs).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const withError = renderDashboardHtml(
      { worktrees: [view()] },
      options,
      { ...logView, text: '', error: '[SERVICE_NOT_FOUND] missing' },
    );
    expect(withError).toContain('[SERVICE_NOT_FOUND] missing');
  });

  it('does not render an Open button for services without URLs', () => {
    const state: DashboardState = { worktrees: [view({ services: [view().services[1]!], serviceCount: 1, runningCount: 0 })] };
    const html = renderDashboardHtml(state, options);
    expect(html).not.toContain('data-action="open"');
    expect(html).toContain('data-action="logs"');
    expect(html).toContain('worker');
    expect(html).toContain('4300');
  });

  it('renders conflict recovery actions when node_modules already exists', () => {
    const conflicted = view({
      preparationStatus: 'error',
      lastError: 'Target worktree already has node_modules (/repo/agent/node_modules). Use force to replace it.',
    });
    const html = renderDashboardHtml({ worktrees: [conflicted] }, options);
    expect(html).toContain('data-action="adoptPrepareAndStart"');
    expect(html).toContain('data-action="forcePrepareAndStart"');
  });

  it('renders Setup Wizard & guided onboarding card on unprepared worktrees without clutter', () => {
    const discovered = view({
      preparationStatus: 'discovered',
      dependencyStrategy: null,
      dependencyRationale: null,
      services: [],
      serviceCount: 0,
      runningCount: 0,
    });
    const html = renderDashboardHtml({ worktrees: [discovered] }, options);
    expect(html).toContain('id="wt-select"');
    expect(html).toContain('Interactive Setup Guide — feature/agent');
    expect(html).toContain('data-action="setupWizard"');
    expect(html).toContain('data-action="prepareAndStart"');
    expect(html).toContain('data-action="createConfig"');
    expect(html).not.toContain('data-action="restart"');
  });

  it('renders collapsible service groups with Start Group and Stop Group actions', () => {
    const groupedView = view({
      services: [
        { ...view().services[0]!, name: 'mcp-github-dev', directory: 'mcp/github' },
        { ...view().services[1]!, name: 'mcp-gitlab-dev', directory: 'mcp/gitlab' },
      ],
      serviceCount: 2,
    });
    const html = renderDashboardHtml({ worktrees: [groupedView], groupingMode: 'auto' }, options);
    expect(html).toContain('Grouped');
    expect(html).toContain('<details class="service-group" open>');
    expect(html).toContain('Start Group');
    expect(html).toContain('Stop Group');
    expect(html).toContain('data-service-names="mcp-github-dev,mcp-gitlab-dev"');
  });

  it('renders inline service errors, Terminal/Shell actions, health label, and worktree filter', () => {
    const mixed = view({
      isCurrent: true,
      services: [
        { ...view().services[0]!, runtime: 'running', health: 'not-applicable', healthy: true },
        {
          ...view().services[1]!,
          runtime: 'failed',
          health: 'unknown',
          healthy: false,
          urls: ['http://localhost:4300'],
          lastError: 'Exited with code 1: Missing VITE_PORT',
        },
      ],
    });
    const html = renderDashboardHtml({ worktrees: [mixed] }, options);
    expect(html).toContain('id="wt-filter"');
    expect(html).toContain('id="wt-active-only"');
    expect(html).toContain('data-action="openTerminal"');
    expect(html).toContain('data-action="openWorktreeTerminal"');
    expect(html).toContain('running · healthy');
    expect(html).toContain('Exited with code 1: Missing VITE_PORT');
    // Only the running service gets an Open button in the Services tab; failed service does not.
    const servicesTabHtml = html.slice(
      html.indexOf('data-tab-panel="services"'),
      html.indexOf('data-tab-panel="overall"'),
    );
    const openButtons = servicesTabHtml.match(/data-action="open"/g) ?? [];
    expect(openButtons).toHaveLength(1);
  });

  it('renders Running Now strip, My Stack pinned section, and collapses large unused groups', () => {
    const largeServices = [
      { ...view().services[0]!, name: 'backend-dev', directory: 'backend' },
      { ...view().services[1]!, name: 'frontend-dev', directory: 'frontend' },
      { ...view().services[1]!, name: 'mcp-github', directory: 'mcp/github' },
      { ...view().services[1]!, name: 'mcp-gitlab', directory: 'mcp/gitlab' },
      { ...view().services[1]!, name: 'mcp-figma', directory: 'mcp/figma' },
      { ...view().services[1]!, name: 'mcp-postgres', directory: 'mcp/postgres' },
      { ...view().services[1]!, name: 'mcp-slack', directory: 'mcp/slack' },
    ];
    const html = renderDashboardHtml(
      {
        worktrees: [view({ isCurrent: true, services: largeServices, serviceCount: 7, runningCount: 1 })],
        groupingMode: 'auto',
        pinnedServices: ['backend-dev', 'frontend-dev'],
      },
      options,
    );
    expect(html).toContain('Live Now');
    expect(html).toContain('Ports &amp; Env');
    expect(html).toContain('id="add-svc-form"');
    expect(html).toContain('★ My Stack');
    expect(html).toContain('Start My Stack (2)');
    expect(html).toContain('data-action="togglePin"');
    expect(html).toContain('data-action="editCommand"');
    expect(html).toContain('data-action="removeService"');
    expect(html).toContain('data-action="copyText"');
    // Large (5-service) mcp group with 0 running should start collapsed.
    expect(html).toContain('<details class="service-group">\n<summary><span class="group-title">mcp</span>');
  });

  it('renders the interactive 3-step Setup Wizard when wizard state is active', () => {
    const html = renderDashboardHtml(
      {
        worktrees: [view({ isCurrent: true })],
        wizard: {
          worktreePath: '/repo/develop',
          worktreeLabel: 'develop',
          configPath: '/repo/.git/branchdock/config.json',
          dependencyStrategy: 'auto',
          hasExistingNodeModules: true,
          candidates: [
            {
              name: 'backend-dev',
              directory: 'backend',
              command: 'npm run dev',
              portVariable: 'PORT',
              dependsOn: [],
              selected: true,
            },
          ],
        },
      },
      options,
    );
    expect(html).toContain('id="setup-wizard"');
    expect(html).toContain('Configure Branchdock for develop');
    expect(html).toContain('data-wiz-step="1"');
    expect(html).toContain('data-wiz-step="2"');
    expect(html).toContain('data-wiz-step="3"');
    expect(html).toContain('id="wiz-adopt"');
    expect(html).toContain('data-action="cancelWizard"');
  });

  it('orders Setup & Help first, renders Overall tab across worktrees, and does not duplicate pinned services', () => {
    const pinnedOnly = view({
      isCurrent: true,
      services: [
        { ...view().services[0]!, name: 'backend-dev' },
        { ...view().services[1]!, name: 'frontend-start' },
      ],
      serviceCount: 2,
    });
    const secondWorktree = view({
      path: '/repo/feat-auth',
      branch: 'feat/auth',
      isCurrent: false,
      isMain: false,
      services: [{ ...view().services[0]!, name: 'auth-api', port: 4050 }],
      serviceCount: 1,
      runningCount: 1,
    });
    const html = renderDashboardHtml(
      {
        worktrees: [pinnedOnly, secondWorktree],
        pinnedServices: ['backend-dev', 'frontend-start'],
      },
      options,
    );

    // Setup & Help tab appears before Services, which appears before Overall, which appears before Ports & Env.
    const setupIdx = html.indexOf('data-tab="setup"');
    const servicesIdx = html.indexOf('data-tab="services"');
    const overallIdx = html.indexOf('data-tab="overall"');
    const portsIdx = html.indexOf('data-tab="ports"');
    expect(setupIdx).toBeGreaterThan(-1);
    expect(setupIdx).toBeLessThan(servicesIdx);
    expect(servicesIdx).toBeLessThan(overallIdx);
    expect(overallIdx).toBeLessThan(portsIdx);

    // Services tab renders pinned services once in My Stack and does not repeat them in an all-section below.
    const servicesPanel = html.slice(
      html.indexOf('data-tab-panel="services"'),
      html.indexOf('data-tab-panel="overall"'),
    );
    expect(servicesPanel).toContain('★ My Stack');
    expect(servicesPanel).not.toContain('<section class="all-section">');
    expect(servicesPanel.match(/data-service-name="backend-dev"/g)?.length).toBeGreaterThan(0);
    // Toggle pin, copy, remove, edit all target the service once each in a single row.
    expect(servicesPanel.match(/data-action="togglePin"/g)).toHaveLength(2);

    // Overall tab lists services from both worktrees in one view.
    const overallPanel = html.slice(
      html.indexOf('data-tab-panel="overall"'),
      html.indexOf('data-tab-panel="ports"'),
    );
    expect(overallPanel).toContain('All Repository Worktrees &amp; Services');
    expect(overallPanel).toContain('feat/auth');
    expect(overallPanel).toContain('auth-api');
    expect(overallPanel).toContain('backend-dev');
  });
});
