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
        logFile: '/repo/.git/worktree-manager/logs/wt_1/web.log',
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
        logFile: '/repo/.git/worktree-manager/logs/wt_1/worker.log',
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

    for (const action of ['prepare', 'prepareAndStart', 'start', 'stop', 'restart']) {
      expect(html).toContain(`data-action="${action}"`);
    }
    expect(html).toContain('data-action="open"');
    expect(html).toContain('data-service-name="&lt;b&gt;web&lt;/b&gt;"');
    expect(html).toContain('http://localhost:4200/?x=&quot;y&quot;');
    expect(html).toContain('1/1 running');
    expect(html).toContain('lockfile fingerprints match');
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
});
