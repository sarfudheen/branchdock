import path from 'node:path';
import {
  isWorktreeManagerError,
  type EngineEventBus,
  type Worktree,
  type WorktreeEnvironmentEngine,
  type WorktreeEnvironmentStatus,
} from '@worktree-manager/core';
import {
  buildWorktreeView,
  worktreeDescription,
  worktreeLabel,
  type DashboardState,
  type LogView,
  type TreeNode,
  type WorktreeView,
} from './model.js';

export interface WorktreeChoice {
  label: string;
  description: string;
  path: string;
}

export interface ServiceChoice {
  label: string;
  description: string;
  name: string;
}

export type LogsMessage =
  | { type: 'logs'; worktreePath: string; serviceName: string; logs: string }
  | { type: 'logs-error'; worktreePath: string; serviceName: string; message: string };

export interface ControllerHost {
  notify(level: 'info' | 'warning' | 'error', message: string): void;
  refreshTree(): void;
  updateDashboard(state: DashboardState, logView: LogView | null): void;
  sendLogs(message: LogsMessage): void;
  openExternal(url: string): Promise<void>;
  pickWorktree(choices: WorktreeChoice[]): Promise<string | undefined>;
  pickService(choices: ServiceChoice[]): Promise<string | undefined>;
  workspacePaths(): string[];
}

export interface ControllerOptions {
  events?: EngineEventBus;
  logIntervalMs?: number;
  logTail?: number;
}

export function formatError(error: unknown): string {
  if (isWorktreeManagerError(error)) {
    return `[${error.code}] ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Thin client coordinator: calls the Core Engine and turns results into UI
 * state. It owns no orchestration logic; the engine does all work.
 */
export class WorktreeController {
  private worktrees: Worktree[] = [];
  private statuses = new Map<string, WorktreeEnvironmentStatus>();
  private statusErrors = new Map<string, string>();
  private repoPath: string | undefined;
  private activeLog: LogView | null = null;
  private logTimer: ReturnType<typeof setInterval> | null = null;
  private logPolling = false;
  private disposed = false;
  private readonly unsubscribers: (() => void)[] = [];

  constructor(
    private readonly engine: WorktreeEnvironmentEngine,
    private readonly host: ControllerHost,
    private readonly options: ControllerOptions = {},
  ) {
    const events = options.events;
    if (events !== undefined) {
      this.unsubscribers.push(
        events.on('service:failed', (payload) => {
          this.host.notify(
            'warning',
            `Service "${payload.serviceName}" failed: [${payload.code}] ${payload.message}`,
          );
        }),
        events.on('port:reassigned', (payload) => {
          this.host.notify(
            'info',
            `Service "${payload.serviceName}" moved from port ${payload.previousPort} to ${payload.newPort}.`,
          );
        }),
      );
    }
  }

  /** Discovers the repository from the first workspace folder at activation. */
  async initialize(): Promise<void> {
    const workspace = this.host.workspacePaths()[0];
    if (workspace === undefined) {
      this.publish();
      return;
    }
    this.repoPath = workspace;
    try {
      await this.load();
    } catch {
      // Activation stays quiet; explicit commands report errors.
      this.publish();
    }
  }

  async discover(repoPath?: string): Promise<void> {
    const target = repoPath ?? this.repoPath ?? this.host.workspacePaths()[0];
    if (target === undefined) {
      this.host.notify('error', 'Open a Git repository folder first.');
      return;
    }
    try {
      this.repoPath = target;
      await this.load();
    } catch (error) {
      this.host.notify('error', formatError(error));
    }
  }

  getDashboardState(): DashboardState {
    return {
      worktrees: this.worktrees.map((worktree) => this.viewFor(worktree)),
    };
  }

  getWorktreeNodes(): TreeNode[] {
    return this.getDashboardState().worktrees.map((view) => ({ kind: 'worktree', view }));
  }

  getLogView(): LogView | null {
    return this.activeLog;
  }

  private viewFor(worktree: Worktree): WorktreeView {
    return buildWorktreeView(
      worktree,
      this.statuses.get(worktree.path),
      this.statusErrors.get(worktree.path) ?? null,
    );
  }

  private publish(): void {
    this.host.refreshTree();
    this.host.updateDashboard(this.getDashboardState(), this.activeLog);
  }

  private async load(): Promise<void> {
    if (this.repoPath === undefined) {
      this.publish();
      return;
    }
    const discovered = await this.engine.discoverWorktrees(this.repoPath);
    this.worktrees = discovered.filter((worktree) => !worktree.isBare);
    const statuses = new Map<string, WorktreeEnvironmentStatus>();
    const errors = new Map<string, string>();
    await Promise.all(
      this.worktrees.map(async (worktree) => {
        if (worktree.isPrunable) {
          errors.set(worktree.path, 'Worktree directory is missing (prunable).');
          return;
        }
        try {
          statuses.set(worktree.path, await this.engine.getStatus(worktree.path));
        } catch (error) {
          errors.set(worktree.path, formatError(error));
        }
      }),
    );
    this.statuses = statuses;
    this.statusErrors = errors;
    if (
      this.activeLog !== null &&
      !this.worktrees.some((worktree) => worktree.path === this.activeLog?.worktreePath)
    ) {
      this.stopLogs();
    }
    this.publish();
  }

  private async reload(): Promise<void> {
    try {
      await this.load();
    } catch (error) {
      this.host.notify('error', formatError(error));
    }
  }

  private async resolveTarget(providedPath?: string): Promise<string | undefined> {
    if (providedPath !== undefined) {
      return providedPath;
    }
    if (this.worktrees.length === 0 && this.repoPath === undefined) {
      await this.discover();
    }
    if (this.worktrees.length === 0) {
      return undefined;
    }
    return this.host.pickWorktree(
      this.worktrees.map((worktree) => {
        const view = this.viewFor(worktree);
        return {
          label: worktreeLabel(view),
          description: `${view.path} · ${worktreeDescription(view)}`,
          path: worktree.path,
        };
      }),
    );
  }

  // ------------------------------------------------------------- command entry points

  private async withTarget(
    providedPath: string | undefined,
    action: (worktreePath: string) => Promise<void>,
  ): Promise<void> {
    const target = await this.resolveTarget(providedPath);
    if (target !== undefined) {
      await action(target);
    }
  }

  async runPrepare(providedPath?: string): Promise<void> {
    await this.withTarget(providedPath, (target) => this.prepare(target));
  }

  async runPrepareAndStart(providedPath?: string): Promise<void> {
    await this.withTarget(providedPath, (target) => this.prepareAndStart(target));
  }

  async runStart(providedPath?: string): Promise<void> {
    await this.withTarget(providedPath, (target) => this.start(target));
  }

  async runStop(providedPath?: string): Promise<void> {
    await this.withTarget(providedPath, (target) => this.stop(target));
  }

  async runRestart(providedPath?: string): Promise<void> {
    await this.withTarget(providedPath, (target) => this.restart(target));
  }

  async runShowPorts(providedPath?: string): Promise<void> {
    await this.withTarget(providedPath, (target) => this.showPorts(target));
  }

  async runOpenApplication(providedPath?: string, providedService?: string): Promise<void> {
    await this.withTarget(providedPath, (target) => this.openApplication(target, providedService));
  }

  async resolveLogTarget(
    providedPath?: string,
    providedService?: string,
  ): Promise<{ worktreePath: string; serviceName: string } | undefined> {
    const worktreePath = await this.resolveTarget(providedPath);
    if (worktreePath === undefined) {
      return undefined;
    }
    if (providedService !== undefined) {
      return { worktreePath, serviceName: providedService };
    }
    const status = await this.statusOf(worktreePath);
    if (status === undefined) {
      return undefined;
    }
    if (status.services.length === 0) {
      this.host.notify('warning', `No services are defined for ${worktreeLabel(status.worktree)}.`);
      return undefined;
    }
    const serviceName = await this.host.pickService(
      status.services.map((service) => ({
        label: service.name,
        description: `${service.runtime}${service.port === null ? '' : ` · port ${service.port}`}`,
        name: service.name,
      })),
    );
    if (serviceName === undefined) {
      return undefined;
    }
    return { worktreePath, serviceName };
  }

  // ------------------------------------------------------------------ low-level actions

  private async runLogged(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      this.host.notify('error', formatError(error));
    } finally {
      await this.reload();
    }
  }

  async prepare(worktreePath: string): Promise<void> {
    await this.runLogged(async () => {
      const result = await this.engine.prepareWorktree(worktreePath);
      this.host.notify(
        'info',
        `Prepared ${worktreeLabel(result.worktree)}: ${result.status}.`,
      );
      for (const warning of result.warnings) {
        this.host.notify('warning', warning);
      }
    });
  }

  async prepareAndStart(worktreePath: string): Promise<void> {
    await this.runLogged(async () => {
      const result = await this.engine.prepareAndStart(worktreePath);
      if (result.ready) {
        this.host.notify(
          'info',
          `Prepared and started ${worktreeLabel(result.preparation.worktree)}.`,
        );
      }
    });
  }

  private async startLike(
    worktreePath: string,
    verb: 'Started' | 'Restarted',
    run: (path: string) => Promise<{ ready: boolean }[]>,
  ): Promise<void> {
    await this.runLogged(async () => {
      const results = await run(worktreePath);
      const name = this.nameFor(worktreePath);
      if (results.length === 0) {
        this.host.notify('info', `No services are defined for ${name}.`);
      } else if (results.every((result) => result.ready)) {
        this.host.notify('info', `${verb} ${results.length} service(s) for ${name}.`);
      }
    });
  }

  async start(worktreePath: string): Promise<void> {
    await this.startLike(worktreePath, 'Started', (target) => this.engine.startServices(target));
  }

  async restart(worktreePath: string): Promise<void> {
    await this.startLike(worktreePath, 'Restarted', (target) => this.engine.restartServices(target));
  }

  async stop(worktreePath: string): Promise<void> {
    await this.runLogged(async () => {
      await this.engine.stopServices(worktreePath);
      this.host.notify('info', `Stopped services for ${this.nameFor(worktreePath)}.`);
    });
  }

  async showPorts(worktreePath: string): Promise<void> {
    await this.runLogged(async () => {
      const status = await this.engine.getStatus(worktreePath);
      const name = worktreeLabel(status.worktree);
      if (status.services.length === 0) {
        this.host.notify('info', `No services are defined for ${name}.`);
        return;
      }
      const lines = status.services.map((service) => {
        if (service.port === null) {
          return `${service.name}: no port`;
        }
        const url = service.urls[0];
        return `${service.name}: ${service.port}${url === undefined ? '' : ` (${url})`}`;
      });
      this.host.notify('info', `Ports for ${name}:\n${lines.join('\n')}`);
    });
  }

  async openApplication(worktreePath: string, serviceName?: string): Promise<void> {
    const status = await this.statusOf(worktreePath);
    if (status === undefined) {
      return;
    }
    const name = worktreeLabel(status.worktree);
    const candidates = status.services.filter((service) => service.urls.length > 0);
    if (candidates.length === 0) {
      this.host.notify('warning', `No service with an HTTP URL is defined for ${name}.`);
      return;
    }
    let selected: (typeof candidates)[number] | undefined;
    if (serviceName !== undefined) {
      selected = candidates.find((service) => service.name === serviceName);
      if (selected === undefined) {
        this.host.notify('error', `Service "${serviceName}" has no HTTP URL for ${name}.`);
        return;
      }
    } else if (candidates.length === 1) {
      selected = candidates[0];
    } else {
      const picked = await this.host.pickService(
        candidates.map((service) => ({
          label: service.name,
          description: service.urls.join(', '),
          name: service.name,
        })),
      );
      selected = picked === undefined ? undefined : candidates.find((s) => s.name === picked);
    }
    const url = selected?.urls[0];
    if (url === undefined) {
      return;
    }
    try {
      await this.host.openExternal(url);
    } catch (error) {
      this.host.notify('error', formatError(error));
    }
  }

  async cleanStale(): Promise<void> {
    const target = this.repoPath ?? this.host.workspacePaths()[0];
    if (target === undefined) {
      this.host.notify('error', 'Open a Git repository folder first.');
      return;
    }
    await this.runLogged(async () => {
      const result = await this.engine.cleanStaleWorktrees(target);
      this.host.notify(
        'info',
        `Cleaned ${result.removed.length} stale worktree(s), stopped ${result.stoppedProcesses.length} process(es).`,
      );
      for (const cleanupError of result.errors) {
        this.host.notify('warning', `[${cleanupError.code}] ${cleanupError.message}`);
      }
    });
  }

  // ---------------------------------------------------------------------- log streaming

  async watchLogs(worktreePath: string, serviceName: string): Promise<void> {
    this.stopLogs();
    if (this.disposed) {
      return;
    }
    const active: LogView = { worktreePath, serviceName, text: '', error: null };
    this.activeLog = active;
    await this.pollLogs();
    if (this.disposed || this.activeLog !== active) {
      return;
    }
    const interval = this.options.logIntervalMs ?? 1000;
    this.logTimer = setInterval(() => {
      void this.pollLogs();
    }, interval);
    this.logTimer.unref?.();
  }

  stopLogs(): void {
    if (this.logTimer !== null) {
      clearInterval(this.logTimer);
      this.logTimer = null;
    }
    this.activeLog = null;
  }

  private async pollLogs(): Promise<void> {
    const active = this.activeLog;
    if (active === null || this.logPolling) {
      return;
    }
    this.logPolling = true;
    try {
      const logs = await this.engine.getServiceLogs(active.worktreePath, active.serviceName, {
        tail: this.options.logTail ?? 200,
      });
      if (this.activeLog === active) {
        active.text = logs;
        active.error = null;
        this.host.sendLogs({
          type: 'logs',
          worktreePath: active.worktreePath,
          serviceName: active.serviceName,
          logs,
        });
      }
    } catch (error) {
      if (this.activeLog === active) {
        const message = formatError(error);
        active.error = message;
        this.host.sendLogs({
          type: 'logs-error',
          worktreePath: active.worktreePath,
          serviceName: active.serviceName,
          message,
        });
        if (this.logTimer !== null) {
          clearInterval(this.logTimer);
          this.logTimer = null;
        }
      }
    } finally {
      this.logPolling = false;
    }
  }

  // ------------------------------------------------------------ dashboard messages

  async handleDashboardMessage(message: unknown): Promise<void> {
    if (typeof message !== 'object' || message === null) {
      return;
    }
    const data = message as Record<string, unknown>;
    const action = data['action'];
    if (data['type'] !== 'action' || typeof action !== 'string') {
      return;
    }
    if (action === 'refresh') {
      await this.discover(this.repoPath);
      return;
    }
    if (action === 'clean') {
      await this.cleanStale();
      return;
    }
    const readString = (value: unknown): string | undefined =>
      typeof value === 'string' && value.length > 0 ? value : undefined;
    const worktreePath = readString(data['worktreePath']);
    const serviceName = readString(data['serviceName']);
    if (worktreePath === undefined) {
      if (action === 'prepare' || action === 'prepareAndStart' || action === 'start' ||
        action === 'stop' || action === 'restart' || action === 'open' || action === 'logs') {
        this.host.notify('error', 'No worktree was selected.');
      }
      return;
    }
    switch (action) {
      case 'prepare':
        await this.prepare(worktreePath);
        return;
      case 'prepareAndStart':
        await this.prepareAndStart(worktreePath);
        return;
      case 'start':
        await this.start(worktreePath);
        return;
      case 'stop':
        await this.stop(worktreePath);
        return;
      case 'restart':
        await this.restart(worktreePath);
        return;
      case 'open':
        await this.openApplication(worktreePath, serviceName);
        return;
      case 'logs':
        if (serviceName === undefined) {
          this.host.notify('error', 'No service was selected.');
        } else {
          await this.watchLogs(worktreePath, serviceName);
        }
        return;
      default:
        return;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopLogs();
    for (const unsubscribe of this.unsubscribers) {
      unsubscribe();
    }
    this.unsubscribers.length = 0;
  }

  private nameFor(worktreePath: string): string {
    const worktree = this.worktrees.find((item) => item.path === worktreePath);
    return worktree === undefined ? path.basename(worktreePath) : worktreeLabel(worktree);
  }

  private async statusOf(worktreePath: string): Promise<WorktreeEnvironmentStatus | undefined> {
    try {
      return await this.engine.getStatus(worktreePath);
    } catch (error) {
      this.host.notify('error', formatError(error));
      return undefined;
    }
  }
}
