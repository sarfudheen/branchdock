import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WorktreeEnvironmentStatus } from '../../core/src/index.js';
import { createEventBus } from '../../core/src/events/bus.js';
import { WorktreeManagerError } from '../../core/src/errors.js';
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
  }, 180_000);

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
  }, 180_000);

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
    expect(JSON.stringify(fake.dashboard)).not.toContain('BRANCHDOCK_WEB_PORT');
  }, 60_000);

  it('prompts to adopt or force-replace on DEPENDENCY_CONFLICT and skips status errors on prunable worktrees', async () => {
    const calls: { force?: boolean; adoptExistingDependencies?: boolean }[] = [];
    const mainWorktree = {
      id: 'wt_main',
      path: '/repo/main',
      commonDir: '/repo/.git',
      branch: 'main',
      head: 'abc',
      isMain: true,
      isBare: false,
      isDetached: false,
      isPrunable: false,
      referenceWorktreeId: null,
    };
    const prunableWorktree = {
      ...mainWorktree,
      id: 'wt_prunable',
      path: '/repo/missing',
      branch: 'old-branch',
      isMain: false,
      isPrunable: true,
    };
    const fake = createFakeHost();
    fake.workspaces = ['/repo/main'];
    let chosenAction: string | undefined = 'Use Existing node_modules';
    fake.host.chooseAction = async () => chosenAction;
    const progressTitles: string[] = [];
    fake.host.withProgress = async (title, task) => {
      progressTitles.push(title);
      return task();
    };
    const mockEngine = {
      discoverWorktrees: async () => [prunableWorktree, mainWorktree],
      getStatus: async (worktreePath: string) => {
        if (worktreePath === prunableWorktree.path) {
          throw new Error('should not query status of prunable worktree');
        }
        return {
          worktree: mainWorktree,
          preparation: {
            status: 'discovered' as const,
            preparedAt: null,
            packageManager: null,
            dependencyStrategy: null,
            dependencyRationale: null,
            dependencyFingerprint: null,
            lastError: null,
          },
          services: [],
          ports: [],
          stale: false,
          reconciledAt: '2026-01-01T00:00:00.000Z',
        };
      },
      prepareWorktree: async (_path: string, options = {}) => {
        calls.push({
          force: options.force,
          adoptExistingDependencies: options.adoptExistingDependencies,
        });
        if (!options.force && !options.adoptExistingDependencies) {
          throw new WorktreeManagerError(
            'DEPENDENCY_CONFLICT',
            'Target worktree already has node_modules (/repo/main/node_modules). Use force to replace it.',
          );
        }
        return {
          worktree: mainWorktree,
          status: 'prepared' as const,
          configSource: 'defaults' as const,
          dependencies: {
            decision: {
              strategy: 'cached-install' as const,
              rationale: 'adopted',
              fingerprint: {
                packageManager: 'npm' as const,
                lockfileHash: null,
                manifestsHash: 'x',
                nodeMajor: '24',
                platform: 'win32',
                arch: 'x64',
                combined: 'fp',
              },
              signals: {
                referenceWorktreePath: '/repo/main',
                referenceHasNodeModules: true,
                lockfileParity: true,
                platformMatches: true,
                nativeAddonsDetected: false,
                workspaceLayout: false,
                referenceVerified: false,
                storeAvailable: null,
              },
            },
            status: 'already-satisfied' as const,
            nodeModulesPath: '/repo/main/node_modules',
            durationMs: 1,
            warnings: [],
          },
          environment: {
            copiedFiles: [],
            skippedFiles: [],
            generatedEnvFile: '.env.worktree.local',
            generatedEnvVariables: [],
            gitExcludeUpdated: false,
          },
          ports: [],
          services: [],
          warnings: [],
          durationMs: 1,
        };
      },
    } as unknown as Parameters<typeof WorktreeController>[0] extends never
      ? never
      : ConstructorParameters<typeof WorktreeController>[0];

    const controller = new WorktreeController(mockEngine, fake.host);
    await controller.initialize();
    const views = fake.dashboard?.state.worktrees ?? [];
    // Current workspace worktree is sorted first and marked current; prunable has no statusError.
    expect(views[0]?.path).toBe('/repo/main');
    expect(views[0]?.isCurrent).toBe(true);
    expect(views[1]?.isPrunable).toBe(true);
    expect(views[1]?.statusError).toBeNull();

    await controller.runPrepare('/repo/main');
    expect(calls).toEqual([
      { force: undefined, adoptExistingDependencies: undefined },
      { force: undefined, adoptExistingDependencies: true },
    ]);
    expect(progressTitles.length).toBeGreaterThan(0);

    chosenAction = 'Replace (Force)';
    await controller.runPrepare('/repo/main');
    expect(calls.at(-1)).toEqual({ force: true, adoptExistingDependencies: undefined });
  });

  it('opens VS Code integrated terminals automatically on start when enabled and opens worktree shells', async () => {
    const mainWorktree = {
      id: 'wt_main',
      path: '/repo/main',
      commonDir: '/repo/.git',
      branch: 'main',
      head: 'abc',
      isMain: true,
      isBare: false,
      isDetached: false,
      isPrunable: false,
      referenceWorktreeId: null,
    };
    const fake = createFakeHost();
    fake.workspaces = ['/repo/main'];
    const openedServiceTerminals: { serviceName: string; port: number | null }[] = [];
    const openedShells: string[] = [];
    fake.host.shouldOpenTerminalOnStart = () => true;
    fake.host.openServiceTerminal = async (_path, serviceName, _label, port) => {
      openedServiceTerminals.push({ serviceName, port });
    };
    fake.host.openWorktreeTerminal = (worktreePath) => {
      openedShells.push(worktreePath);
    };
    const mockEngine = {
      discoverWorktrees: async () => [mainWorktree],
      getStatus: async () => ({
        worktree: mainWorktree,
        preparation: {
          status: 'ready' as const,
          preparedAt: '2026-01-01T00:00:00.000Z',
          packageManager: 'npm' as const,
          dependencyStrategy: 'cached-install' as const,
          dependencyRationale: 'ok',
          dependencyFingerprint: 'fp',
          lastError: null,
        },
        services: [],
        ports: [],
        stale: false,
        reconciledAt: '2026-01-01T00:00:00.000Z',
      }),
      startServices: async () => [
        {
          name: 'backend',
          status: 'ready' as const,
          ready: true,
          port: 3000,
          portVariable: 'PORT',
          urls: ['http://localhost:3000'],
          pid: 100,
          logFile: '/tmp/backend.log',
          error: null,
          warnings: [],
        },
      ],
    } as unknown as ConstructorParameters<typeof WorktreeController>[0];

    const controller = new WorktreeController(mockEngine, fake.host);
    await controller.initialize();
    await controller.start('/repo/main');
    expect(openedServiceTerminals).toEqual([{ serviceName: 'backend', port: 3000 }]);

    await controller.handleDashboardMessage({
      type: 'action',
      action: 'openWorktreeTerminal',
      worktreePath: '/repo/main',
    });
    expect(openedShells).toEqual(['/repo/main']);
  });

  it('creates shared repo config outside the working tree and applies it across worktrees', async () => {
    const base = await findFreePortBlock(20);
    const repo = cleanup.trackRepo(await createTestRepo());
    const openedFiles: string[] = [];
    const { fake, controller } = setup(repo);
    fake.host.openFile = async (filePath) => {
      openedFiles.push(filePath);
    };
    const agent = await repo.createWorktree('agent-shared');
    cleanup.trackEngineStop(agent);
    await controller.initialize();

    await controller.runCreateConfig(repo.mainPath);
    expect(openedFiles).toHaveLength(1);
    const sharedConfigPath = openedFiles[0]!;
    expect(sharedConfigPath).toContain('branchdock');
    expect(sharedConfigPath).toMatch(/config\.json$/);
    // Replace starter config with a working server config and verify it applies to the agent worktree.
    await fs.writeFile(sharedConfigPath, JSON.stringify(twoServiceConfig(base), null, 2), 'utf8');
    // Neither worktree should contain .branchdock.json.
    await expect(fs.access(path.join(repo.mainPath, '.branchdock.json'))).rejects.toThrow();
    await expect(fs.access(path.join(agent, '.branchdock.json'))).rejects.toThrow();

    await createMainNodeModules(repo);
    await controller.runStart(agent);
    expect((await httpGet(base, '/health')).status).toBe(200);
    await controller.runStop(agent);
  }, 60_000);

  it('pins My Stack services, edits commands in shared config, and switches selected worktree', async () => {
    const repo = cleanup.trackRepo(await createTestRepo());
    const agent = await repo.createWorktree('agent-pin');
    cleanup.trackEngineStop(agent);
    const { fake, controller } = setup(repo);
    fake.host.promptInput = async () => 'npm run custom-start';
    await controller.initialize();

    await controller.handleDashboardMessage({
      type: 'action',
      action: 'selectWorktree',
      worktreePath: agent,
    });
    expect(fake.dashboard?.state.selectedWorktreePath).toBe(agent);

    await controller.handleDashboardMessage({
      type: 'action',
      action: 'togglePin',
      serviceName: 'backend',
    });
    expect(fake.dashboard?.state.pinnedServices).toEqual(['backend']);

    await controller.handleDashboardMessage({
      type: 'action',
      action: 'editCommand',
      worktreePath: agent,
      serviceName: 'backend',
    });
    const configPath = path.join(repo.mainPath, '.git', 'branchdock', 'config.json');
    const saved = JSON.parse(await fs.readFile(configPath, 'utf8')) as {
      services: { name: string; command: string }[];
    };
    expect(saved.services.find((service) => service.name === 'backend')?.command).toBe(
      'npm run custom-start',
    );
  }, 60_000);

  it('opens in-panel Setup Wizard, saves selected services and strategy, and clears wizard state', async () => {
    const repo = cleanup.trackRepo(await createTestRepo());
    await repo.writeFile(
      'backend/package.json',
      JSON.stringify({ name: 'backend', scripts: { dev: 'node ../server.mjs' } }),
    );
    await repo.commitAll('add backend script');
    const agent = await repo.createWorktree('agent-wizard');
    cleanup.trackEngineStop(agent);
    const { fake, controller } = setup(repo);
    let openedDashboard = 0;
    fake.host.openDashboard = () => {
      openedDashboard += 1;
    };
    await controller.initialize();

    await controller.runSetupWizard(agent);
    expect(openedDashboard).toBe(1);
    const wizard = fake.dashboard?.state.wizard;
    expect(wizard?.worktreePath).toBe(agent);
    expect(wizard?.candidates.map((c) => c.name)).toEqual(['backend-dev']);

    await controller.handleDashboardMessage({
      type: 'action',
      action: 'completeWizard',
      worktreePath: agent,
      dependencyStrategy: 'symlink',
      adoptExisting: false,
      launchMode: 'save',
      services: [
        {
          name: 'backend-dev',
          directory: 'backend',
          command: 'npm run dev',
          portVariable: 'PORT',
        },
      ],
    });

    const sharedConfig = path.join(repo.mainPath, '.git', 'branchdock', 'config.json');
    const saved = JSON.parse(await fs.readFile(sharedConfig, 'utf8')) as {
      dependencyStrategy: string;
      services: { name: string; directory: string }[];
    };
    expect(saved.dependencyStrategy).toBe('symlink');
    expect(saved.services.map((svc) => svc.name)).toEqual(['backend-dev']);
    expect(fake.dashboard?.state.pinnedServices).toEqual(['backend-dev']);
    expect(fake.dashboard?.state.wizard).toBeUndefined();

    // Add, remove, and copy actions via dashboard messages.
    const copied: string[] = [];
    fake.host.copyText = async (text) => {
      copied.push(text);
    };
    await controller.handleDashboardMessage({
      type: 'action',
      action: 'copyText',
      text: 'http://localhost:3000',
    });
    expect(copied).toEqual(['http://localhost:3000']);

    await controller.handleDashboardMessage({
      type: 'action',
      action: 'addService',
      worktreePath: agent,
      serviceName: 'worker',
      directory: 'worker',
      command: 'node index.js',
      portVariable: 'WORKER_PORT',
    });
    const afterAdd = JSON.parse(await fs.readFile(sharedConfig, 'utf8')) as {
      services: { name: string }[];
    };
    expect(afterAdd.services.map((s) => s.name)).toContain('worker');

    await controller.handleDashboardMessage({
      type: 'action',
      action: 'removeService',
      worktreePath: agent,
      serviceName: 'worker',
    });
    const afterRemove = JSON.parse(await fs.readFile(sharedConfig, 'utf8')) as {
      services: { name: string }[];
    };
    expect(afterRemove.services.map((s) => s.name)).not.toContain('worker');
  }, 60_000);
});
