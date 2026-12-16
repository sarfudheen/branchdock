import { describe, expect, it } from 'vitest';
import type {
  ServiceStatus,
  Worktree,
  WorktreeEnvironmentStatus,
} from '../../core/src/index.js';
import {
  buildWorktreeView,
  commandTarget,
  serviceDescription,
  serviceIcon,
  treeChildren,
  worktreeDescription,
  worktreeIcon,
  worktreeLabel,
} from '../src/model.js';

function worktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'wt_main000000000000',
    path: '/repo/main',
    commonDir: '/repo/.git',
    branch: 'main',
    head: 'abc123',
    isMain: true,
    isBare: false,
    isDetached: false,
    isPrunable: false,
    referenceWorktreeId: null,
    ...overrides,
  };
}

function service(
  name: string,
  overrides: Partial<ServiceStatus> = {},
): ServiceStatus {
  return {
    name,
    directory: '.',
    command: `node ${name}.mjs`,
    dependsOn: [],
    runtime: 'stopped',
    health: 'unknown',
    healthy: false,
    pid: null,
    port: 4200,
    portVariable: 'PORT',
    rangeKey: name,
    urls: ['http://localhost:4200'],
    logFile: `/repo/.git/worktree-manager/logs/wt_1/${name}.log`,
    startedAt: null,
    exitCode: null,
    lastError: null,
    stalePidReconciled: false,
    ...overrides,
  };
}

function status(
  owner: Worktree,
  services: ServiceStatus[],
  overrides: Partial<WorktreeEnvironmentStatus['preparation']> = {},
): WorktreeEnvironmentStatus {
  return {
    worktree: owner,
    preparation: {
      status: 'ready',
      preparedAt: '2026-01-01T00:00:00.000Z',
      packageManager: 'npm',
      dependencyStrategy: 'symlink',
      dependencyRationale: 'matching fingerprints',
      dependencyFingerprint: 'fp',
      lastError: null,
      ...overrides,
    },
    services,
    ports: [],
    stale: false,
    reconciledAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('extension view model', () => {
  it('maps engine status into a worktree view with service counts', () => {
    const owner = worktree({
      path: '/repo/agent',
      branch: 'feature/agent',
      isMain: false,
    });
    const raw = status(owner, [
      service('api', { runtime: 'running', health: 'healthy', healthy: true, port: 3000 }),
      service('web', { runtime: 'stopped', healthy: false, health: 'unknown' }),
    ]);
    const view = buildWorktreeView(owner, raw);
    expect(view.preparationStatus).toBe('ready');
    expect(view.dependencyStrategy).toBe('symlink');
    expect(view.serviceCount).toBe(2);
    expect(view.runningCount).toBe(1);
    expect(view.services.map((item) => item.name)).toEqual(['api', 'web']);
    expect(view.statusError).toBeNull();
    expect(worktreeLabel(view)).toBe('feature/agent');
    expect(worktreeDescription(view)).toBe('ready · symlink · 1/2 running');
    expect(worktreeIcon(view)).toBe('pass-filled');
  });

  it('uses discovered defaults and error badges when status is missing or failed', () => {
    const owner = worktree({ path: '/repo/agent', branch: null, isDetached: true });
    const discovered = buildWorktreeView(owner, undefined);
    expect(discovered.preparationStatus).toBe('discovered');
    expect(discovered.services).toEqual([]);
    expect(worktreeLabel(discovered)).toBe('agent');
    expect(worktreeDescription(discovered)).toBe('discovered');
    expect(worktreeIcon(discovered)).toBe('circle-outline');

    const failed = buildWorktreeView(owner, undefined, '[STATE_ERROR] missing');
    expect(worktreeDescription(failed)).toBe('status error · discovered');
    expect(worktreeIcon(failed)).toBe('error');

    const prunable = buildWorktreeView(worktree({ isPrunable: true }), undefined);
    expect(worktreeIcon(prunable)).toBe('warning');

    const readyStopped = buildWorktreeView(
      owner,
      status(owner, [service('api')], { dependencyStrategy: 'cached-install' }),
    );
    expect(worktreeIcon(readyStopped)).toBe('pass');

    const errored = buildWorktreeView(
      owner,
      status(owner, [], { status: 'error', lastError: 'install failed' }),
    );
    expect(worktreeIcon(errored)).toBe('error');

    const preparing = buildWorktreeView(
      owner,
      status(owner, [], { status: 'preparing' }),
    );
    expect(worktreeIcon(preparing)).toBe('sync~spin');
  });

  it('describes service runtime badges and icons', () => {
    const running = service('web', {
      runtime: 'running',
      health: 'healthy',
      healthy: true,
      port: 4200,
    });
    expect(serviceIcon(running)).toBe('pass-filled');
    expect(serviceDescription(running)).toBe('running · port 4200 · healthy');

    const unhealthy = service('web', {
      runtime: 'running',
      health: 'unhealthy',
      healthy: false,
    });
    expect(serviceIcon(unhealthy)).toBe('warning');
    expect(serviceDescription(unhealthy)).toBe('running · port 4200 · unhealthy');

    const failed = service('api', { runtime: 'failed', port: null });
    expect(serviceIcon(failed)).toBe('error');
    expect(serviceDescription(failed)).toBe('failed');

    expect(serviceIcon(service('api', { runtime: 'starting' }))).toBe('sync~spin');
    expect(serviceIcon(service('api', { runtime: 'stopped' }))).toBe('circle-outline');
  });

  it('builds tree children with preparation, dependencies, services, and ports', () => {
    const owner = worktree({ path: '/repo/agent', branch: 'feature/agent', isMain: false });
    const raw = status(owner, [
      service('api', { port: 3000 }),
      service('web', { port: 4200 }),
    ]);
    const children = treeChildren(buildWorktreeView(owner, raw));
    expect(children.map((node) => (node.kind === 'info' ? node.label : node.kind))).toEqual([
      'Preparation',
      'Dependencies',
      'service',
      'service',
      'Ports',
    ]);
    const ports = children.find((node) => node.kind === 'info' && node.label === 'Ports');
    expect(ports?.kind === 'info' ? ports.description : '').toBe('api: 3000, web: 4200');
    const firstService = children.find((node) => node.kind === 'service');
    expect(firstService?.kind === 'service' ? firstService.worktreePath : '').toBe(
      '/repo/agent',
    );

    const unprepared = treeChildren(buildWorktreeView(owner, undefined));
    const emptyPorts = unprepared.find((node) => node.kind === 'info' && node.label === 'Ports');
    expect(emptyPorts?.kind === 'info' ? emptyPorts.description : '').toBe('none');
    const dependencies = unprepared.find(
      (node) => node.kind === 'info' && node.label === 'Dependencies',
    );
    expect(dependencies?.kind === 'info' ? dependencies.description : '').toBe('not prepared');
  });

  it('extracts command targets from strings and tree nodes', () => {
    const owner = worktree({ path: '/repo/agent' });
    const view = buildWorktreeView(owner, undefined);
    const viewWithService = buildWorktreeView(owner, status(owner, [service('api')]));
    const serviceNode = treeChildren(viewWithService).find((node) => node.kind === 'service');
    expect(commandTarget('/repo/agent')).toEqual({
      worktreePath: '/repo/agent',
      serviceName: undefined,
    });
    expect(commandTarget({ kind: 'worktree', view })).toEqual({
      worktreePath: '/repo/agent',
      serviceName: undefined,
    });
    expect(commandTarget({ kind: 'info', label: 'Ports' })).toEqual({
      worktreePath: undefined,
      serviceName: undefined,
    });
    expect(commandTarget(null)).toEqual({
      worktreePath: undefined,
      serviceName: undefined,
    });
    expect(serviceNode?.kind).toBe('service');
    if (serviceNode?.kind === 'service') {
      expect(commandTarget(serviceNode)).toEqual({
        worktreePath: '/repo/agent',
        serviceName: serviceNode.service.name,
      });
    }
  });
});
