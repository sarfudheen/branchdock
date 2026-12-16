import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WorktreeEnvironmentStatus } from '../../core/src/index.js';
import { createEventBus } from '../../core/src/events/bus.js';
import {
  createMainNodeModules,
  createTestEngine,
  createTestRepo,
  findFreePortBlock,
  httpGet,
  writeCommitConfig,
  type TestRepo,
} from '../../core/tests/integration/fixtures.js';
import {
  WorktreeController,
  type ControllerHost,
  type LogsMessage,
  type ServiceChoice,
  type WorktreeChoice,
} from '../src/controller.js';
import type { DashboardState, LogView } from '../src/model.js';
import { createCleanupTracker, twoServiceConfig, waitFor } from './helpers.js';

const cleanup = createCleanupTracker();

afterEach(() => cleanup.run());

interface FakeHost {
  host: ControllerHost;
  notes: { level: string; message: string }[];
  logs: LogsMessage[];
  opened: string[];
  workspaces: string[];
  dashboard: { state: DashboardState; logView: LogView | null } | null;
  treeRefreshes: number;
  worktreePick: (choices: WorktreeChoice[]) => string | undefined;
  servicePick: (choices: ServiceChoice[]) => string | undefined;
}

function createFakeHost(): FakeHost {
  const fake = {
    notes: [],
    logs: [],
    opened: [],
    workspaces: [],
    dashboard: null,
    treeRefreshes: 0,
    worktreePick: (choices: WorktreeChoice[]) => choices[0]?.path,
    servicePick: (choices: ServiceChoice[]) => choices[0]?.name,
  } as unknown as FakeHost;
  fake.host = {
    notify(level, message) {
      fake.notes.push({ level, message });
    },
    refreshTree() {
      fake.treeRefreshes += 1;
    },
    updateDashboard(state, logView) {
      fake.dashboard = { state, logView };
    },
    sendLogs(message) {
      fake.logs.push(message);
    },
    async openExternal(url) {
      fake.opened.push(url);
    },
    async pickWorktree(choices) {
      return fake.worktreePick(choices);
    },
    async pickService(choices) {
      return fake.servicePick(choices);
    },
    workspacePaths() {
      return fake.workspaces;
    },
  };
  return fake;
}

function failingDependencyConfig(portBase: number): Record<string, unknown> {
  return {
    dependencyStrategy: 'symlink',
    ports: {
      strategy: 'incremental',
      ranges: {
        web: [portBase, portBase + 9],
        api: [portBase + 10, portBase + 19],
      },
    },
    services: [
      {
        name: 'api',
        directory: '.',
        command: 'node missing-api.mjs',
        portVariable: 'API_PORT',
        healthCheck: { type: 'http', path: '/health', intervalMs: 50, timeoutMs: 2000 },
      },
      {
        name: 'web',
        directory: '.',
        command: 'node server.mjs',
        portVariable: 'PORT',
        dependsOn: ['api'],
        healthCheck: { type: 'http', path: '/health', intervalMs: 50, timeoutMs: 5000 },
      },
    ],
  };
}

function setup(
  repo: TestRepo,
  options: { logIntervalMs?: number } = {},
): { fake: FakeHost; controller: WorktreeController } {
  const events = createEventBus();
  const engine = createTestEngine({ events });
  const fake = createFakeHost();
  fake.workspaces = [repo.mainPath];
  const controller = new WorktreeController(engine, fake.host, {
    events,
    logIntervalMs: options.logIntervalMs,
  });
  cleanup.on(() => controller.dispose());
  return { fake, controller };
}

describe('VS Code extension controller', () => {
  it('discovers worktrees on activation and stays quiet outside a Git repository', async () => {
    const repo = cleanup.trackRepo(await createTestRepo());
    const agent = await repo.createWorktree('agent-a');
    cleanup.trackEngineStop(agent);
    const { fake, controller } = setup(repo);
    await controller.initialize();

    expect(fake.treeRefreshes).toBeGreaterThan(0);
    expect(fake.notes).toEqual([]);
    const state = fake.dashboard?.state;
    expect(state?.worktrees.map((view) => view.path)).toEqual(
      expect.arrayContaining([repo.mainPath, agent]),
    );
    const agentNode = controller
      .getWorktreeNodes()
      .find((node) => node.kind === 'worktree' && node.view.path === agent);
    expect(agentNode?.kind).toBe('worktree');
    if (agentNode?.kind === 'worktree') {
      expect(agentNode.view.preparationStatus).toBe('discovered');
      expect(agentNode.view.services).toEqual([]);
    }

    const noWorkspace = createFakeHost();
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wtm-vscode-outside-'));
    cleanup.on(() => fs.rm(outsideDir, { recursive: true, force: true }));
    noWorkspace.workspaces = [outsideDir];
    const quiet = new WorktreeController(createTestEngine(), noWorkspace.host);
    await quiet.initialize();
    expect(noWorkspace.notes).toEqual([]);
    expect(noWorkspace.dashboard?.state.worktrees).toEqual([]);
    quiet.dispose();

    const noFolder = createFakeHost();
    const noFolderController = new WorktreeController(createTestEngine(), noFolder.host);
    await noFolderController.initialize();
    expect(noFolder.dashboard?.state.worktrees).toEqual([]);
    await noFolderController.discover();
    expect(noFolder.notes).toEqual([
      { level: 'error', message: 'Open a Git repository folder first.' },
    ]);
    noFolderController.dispose();
  }, 60_000);

  it('prepares, starts, shows ports, opens URLs, streams logs, restarts, and stops', async () => {
    const base = await findFreePortBlock(20);
    const repo = cleanup.trackRepo(await createTestRepo());
    await writeCommitConfig(repo, twoServiceConfig(base));
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-a');
    cleanup.trackEngineStop(agent);
    const { fake, controller } = setup(repo, { logIntervalMs: 25 });
    await controller.initialize();

    fake.worktreePick = (choices) => choices.find((choice) => choice.path === agent)?.path;
    await controller.runPrepare();
    expect(fake.notes.some((note) => note.message.includes('Prepared feature/agent'))).toBe(true);
    const preparedView = fake.dashboard?.state.worktrees.find((view) => view.path === agent);
    expect(preparedView?.preparationStatus).toBe('ready');
    expect(preparedView?.serviceCount).toBe(2);
    expect(preparedView?.services.map((service) => service.name).sort()).toEqual(['api', 'web']);

    await controller.runStart(agent);
    expect(fake.notes.some((note) => note.message === 'Started 2 service(s) for feature/agent-a.')).toBe(
      true,
    );
    expect((await httpGet(base, '/health')).status).toBe(200);
    const runningView = fake.dashboard?.state.worktrees.find((view) => view.path === agent);
    expect(runningView?.runningCount).toBe(2);
    expect(runningView?.services.every((service) => service.healthy)).toBe(true);

    await controller.runShowPorts(agent);
    const portsNote = [...fake.notes].reverse().find((note) => note.message.startsWith('Ports for'));
    expect(portsNote?.level).toBe('info');
    expect(portsNote?.message).toContain(`web: ${base} (http://localhost:${base})`);
    expect(portsNote?.message).toContain(`api: ${base + 10}`);

    await controller.runOpenApplication(agent, 'web');
    expect(fake.opened).toEqual([`http://localhost:${base}`]);
    await controller.openApplication(agent, 'missing');
    expect(fake.notes.some((note) => note.level === 'error' && note.message.includes('missing'))).toBe(
      true,
    );

    const logTarget = await controller.resolveLogTarget(agent, 'web');
    expect(logTarget).toEqual({ worktreePath: agent, serviceName: 'web' });
    await controller.watchLogs(agent, 'web');
    await waitFor(() =>
      fake.logs.some((message) => message.type === 'logs' && message.logs.includes('READY web')),
    );
    expect(fake.logs.at(-1)).toMatchObject({
      type: 'logs',
      worktreePath: agent,
      serviceName: 'web',
    });
    controller.stopLogs();
    expect(controller.getLogView()).toBeNull();
    const logCountAfterStop = fake.logs.length;
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(fake.logs.length).toBe(logCountAfterStop);

    await controller.watchLogs(agent, 'missing');
    expect(fake.logs.at(-1)).toMatchObject({ type: 'logs-error', serviceName: 'missing' });
    controller.stopLogs();

    await controller.runRestart(agent);
    expect(
      fake.notes.some((note) => note.message === 'Restarted 2 service(s) for feature/agent-a.'),
    ).toBe(true);
    expect((await httpGet(base, '/health')).status).toBe(200);

    await controller.runStop(agent);
    expect(fake.notes.some((note) => note.message === 'Stopped services for feature/agent-a.')).toBe(
      true,
    );
    await expect(httpGet(base, '/health')).rejects.toThrow();
    const stoppedView = fake.dashboard?.state.worktrees.find((view) => view.path === agent);
    expect(stoppedView?.runningCount).toBe(0);
  }, 60_000);

  it('handles dashboard actions and notifies failed and blocked services from engine events', async () => {
    const base = await findFreePortBlock(20);
    const repo = cleanup.trackRepo(await createTestRepo());
    await writeCommitConfig(repo, failingDependencyConfig(base));
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-a');
    cleanup.trackEngineStop(agent);
    const { fake, controller } = setup(repo);
    await controller.initialize();

    await controller.handleDashboardMessage({
      type: 'action',
      action: 'prepare',
      worktreePath: agent,
    });
    expect(fake.notes.some((note) => note.message.includes('Prepared feature/agent'))).toBe(true);

    await controller.handleDashboardMessage({
      type: 'action',
      action: 'start',
      worktreePath: agent,
    });
    const warnings = fake.notes.filter((note) => note.level === 'warning').map((note) => note.message);
    expect(
      warnings.some((message) => message.includes('Service "api" failed') && message.includes('SERVICE_START_FAILED')),
    ).toBe(true);
    expect(
      warnings.some(
        (message) =>
          message.includes('Service "web" failed') &&
          message.includes('SERVICE_DEPENDENCY_FAILED'),
      ),
    ).toBe(true);
    expect(fake.notes.some((note) => note.message.startsWith('Started '))).toBe(false);
    const view = fake.dashboard?.state.worktrees.find((item) => item.path === agent);
    expect(view?.services.find((service) => service.name === 'api')?.runtime).toBe('failed');
    expect(view?.services.find((service) => service.name === 'web')?.runtime).toBe('stopped');

    await controller.handleDashboardMessage({
      type: 'action',
      action: 'stop',
      worktreePath: agent,
    });
    expect(fake.notes.some((note) => note.message.includes('Stopped services'))).toBe(true);

    await controller.handleDashboardMessage({
      type: 'action',
      action: 'open',
      worktreePath: agent,
      serviceName: 'missing',
    });
    expect(fake.notes.at(-1)).toMatchObject({
      level: 'error',
      message: expect.stringContaining('has no HTTP URL'),
    });
    await controller.handleDashboardMessage({
      type: 'action',
      action: 'open',
      worktreePath: agent,
      serviceName: 'api',
    });
    expect(fake.opened).toContain(`http://localhost:${base + 10}`);

    await controller.handleDashboardMessage({ type: 'action', action: 'logs', worktreePath: agent });
    expect(fake.notes.at(-1)).toEqual({ level: 'error', message: 'No service was selected.' });

    await controller.handleDashboardMessage({ type: 'action', action: 'prepare' });
    expect(fake.notes.at(-1)).toEqual({ level: 'error', message: 'No worktree was selected.' });

    const notesBefore = fake.notes.length;
    await controller.handleDashboardMessage(null);
    await controller.handleDashboardMessage({ type: 'unknown' });
    await controller.handleDashboardMessage({ type: 'action', action: 'ignored' });
    expect(fake.notes.length).toBe(notesBefore);

    const refreshesBefore = fake.treeRefreshes;
    await controller.handleDashboardMessage({ type: 'action', action: 'refresh' });
    expect(fake.treeRefreshes).toBeGreaterThan(refreshesBefore);
  }, 60_000);

  it('cleans stale worktrees through the engine and refreshes the view', async () => {
    const repo = cleanup.trackRepo(await createTestRepo());
    const agent = await repo.createWorktree('agent-a');
    cleanup.trackEngineStop(agent);
    const { fake, controller } = setup(repo);
    await controller.initialize();
    expect(fake.dashboard?.state.worktrees).toHaveLength(2);

    await repo.git(['worktree', 'remove', '--force', agent]);
    await controller.cleanStale();
    expect(fake.notes).toContainEqual({
      level: 'info',
      message: 'Cleaned 1 stale worktree(s), stopped 0 process(es).',
    });
    expect(fake.dashboard?.state.worktrees.map((view) => view.path)).toEqual([repo.mainPath]);
  }, 60_000);

  it('shows engine status without exposing extra state', async () => {
    const repo = cleanup.trackRepo(await createTestRepo());
    const agent = await repo.createWorktree('agent-a');
    cleanup.trackEngineStop(agent);
    const { fake, controller } = setup(repo);
    await controller.initialize();
    await controller.runPrepare(agent);
    const status = (await createTestEngine().getStatus(agent)) as WorktreeEnvironmentStatus;
    expect(status.preparation.status).toBe('ready');
    const view = fake.dashboard?.state.worktrees.find((item) => item.path === agent);
    expect(view?.services.map((service) => service.name).sort()).toEqual(
      status.services.map((service) => service.name).sort(),
    );
    expect(JSON.stringify(fake.dashboard)).not.toContain('WORKTREE_MANAGER_WEB_PORT');
  }, 60_000);
});
