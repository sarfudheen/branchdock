import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  detectPackageManager,
  isWorktreeManagerError,
  loadWorktreeConfig,
  resolveRepoConfigPath,
  resolveServiceDefinitions,
  type DependencyStrategy,
  type EngineEventBus,
  type PrepareAndStartOptions,
  type PrepareOptions,
  type ResolvedServiceDefinition,
  type Worktree,
  type WorktreeEnvironmentEngine,
  type WorktreeEnvironmentStatus,
} from '@branchdock/core';
import {
  buildWorktreeView,
  worktreeDescription,
  worktreeLabel,
  type DashboardState,
  type LogView,
  type ServiceGroupingMode,
  type SetupWizardCandidate,
  type SetupWizardState,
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
  picked?: boolean;
}

export interface OptionChoice {
  label: string;
  description?: string;
  value: string;
}

export type LogsMessage =
  | { type: 'logs'; worktreePath: string; serviceName: string; logs: string }
  | { type: 'logs-error'; worktreePath: string; serviceName: string; message: string };

export interface ControllerHost {
  notify(level: 'info' | 'warning' | 'error', message: string): void;
  chooseAction?(
    level: 'warning' | 'error',
    message: string,
    actions: readonly string[],
  ): Promise<string | undefined>;
  withProgress?<T>(title: string, task: () => Promise<T>): Promise<T>;
  openFile?(filePath: string): Promise<void>;
  openServiceTerminal?(
    worktreePath: string,
    serviceName: string,
    label: string,
    port: number | null,
    preserveFocus?: boolean,
  ): Promise<void>;
  openWorktreeTerminal?(worktreePath: string, label: string): void;
  shouldOpenTerminalOnStart?(): boolean;
  refreshTree(): void;
  openDashboard?(): void;
  updateDashboard(state: DashboardState, logView: LogView | null): void;
  sendLogs(message: LogsMessage): void;
  openExternal(url: string): Promise<void>;
  copyText?(text: string): Promise<void>;
  pickWorktree(choices: WorktreeChoice[]): Promise<string | undefined>;
  pickService(choices: ServiceChoice[]): Promise<string | undefined>;
  pickServices?(choices: ServiceChoice[], title?: string): Promise<string[] | undefined>;
  pickOption?(choices: OptionChoice[], title?: string): Promise<string | undefined>;
  promptInput?(prompt: string, value: string, placeHolder?: string): Promise<string | undefined>;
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

const ADOPT_EXISTING_ACTION = 'Use Existing node_modules';
const FORCE_REPLACE_ACTION = 'Replace (Force)';
const CREATE_CONFIG_ACTION = 'Configure Services';

const STARTER_CONFIG = {
  dependencyStrategy: 'auto',
  ports: {
    strategy: 'incremental',
    ranges: {
      frontend: [4200, 4299],
      backend: [3000, 3099],
      default: [4000, 4099],
    },
  },
  services: [
    {
      name: 'backend',
      directory: 'backend',
      command: 'npm run dev',
      portVariable: 'PORT',
    },
    {
      name: 'frontend',
      directory: 'frontend',
      command: 'npm run dev -- --port ${PORT}',
      portVariable: 'PORT',
      dependsOn: ['backend'],
    },
  ],
};

function normalizeForMatch(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function findCurrentWorktreePath(
  worktrees: readonly Worktree[],
  workspacePaths: readonly string[],
): string | undefined {
  const workspace = workspacePaths[0];
  if (workspace === undefined) {
    return undefined;
  }
  const normalizedWorkspace = normalizeForMatch(workspace);
  let best: Worktree | undefined;
  for (const worktree of worktrees) {
    const normalizedWorktree = normalizeForMatch(worktree.path);
    const matches =
      normalizedWorkspace === normalizedWorktree ||
      normalizedWorkspace.startsWith(`${normalizedWorktree}${path.sep}`);
    if (matches && (best === undefined || worktree.path.length > best.path.length)) {
      best = worktree;
    }
  }
  return best?.path;
}

/**
 * Thin client coordinator: calls the Core Engine and turns results into UI
 * state. It owns no orchestration logic; the engine does all work.
 */
export class WorktreeController {
  private worktrees: Worktree[] = [];
  private currentWorktreePath: string | undefined;
  private selectedWorktreePath: string | undefined;
  private wizardState: SetupWizardState | null = null;
  private pinnedServices: string[] = [];
  private groupingMode: ServiceGroupingMode = 'auto';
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
    const views = this.worktrees.map((worktree) => this.viewFor(worktree));
    const selected =
      views.find((view) => view.path === this.selectedWorktreePath)?.path ??
      views.find((view) => view.isCurrent)?.path ??
      views[0]?.path;
    return {
      worktrees: views,
      groupingMode: this.groupingMode,
      pinnedServices: [...this.pinnedServices],
      ...(selected === undefined ? {} : { selectedWorktreePath: selected }),
      ...(this.wizardState === null ? {} : { wizard: this.wizardState }),
    };
  }

  getGroupingMode(): ServiceGroupingMode {
    return this.groupingMode;
  }

  toggleGrouping(): void {
    this.groupingMode = this.groupingMode === 'auto' ? 'none' : 'auto';
    this.publish();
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
      this.currentWorktreePath === worktree.path,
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
    const nonBare = discovered.filter((worktree) => !worktree.isBare);
    const currentPath = findCurrentWorktreePath(nonBare, this.host.workspacePaths());
    this.currentWorktreePath = currentPath;
    this.worktrees =
      currentPath === undefined
        ? nonBare
        : [...nonBare].sort((a, b) =>
            a.path === currentPath ? -1 : b.path === currentPath ? 1 : 0,
          );
    const statuses = new Map<string, WorktreeEnvironmentStatus>();
    const errors = new Map<string, string>();
    // Query worktrees sequentially to avoid concurrent SQLite/git contention.
    for (const worktree of this.worktrees) {
      if (worktree.isPrunable) {
        continue;
      }
      try {
        statuses.set(worktree.path, await this.engine.getStatus(worktree.path));
      } catch (error) {
        errors.set(worktree.path, formatError(error));
      }
    }
    this.statuses = statuses;
    this.statusErrors = errors;
    if (this.worktrees.length > 0 && this.pinnedServices.length === 0) {
      await this.loadUiState(this.worktrees[0]!.path);
    }
    if (
      this.activeLog !== null &&
      !this.worktrees.some((worktree) => worktree.path === this.activeLog?.worktreePath)
    ) {
      this.stopLogs();
    }
    this.publish();
  }

  private async uiStatePath(worktreePath: string): Promise<string | undefined> {
    try {
      const configPath = await resolveRepoConfigPath(worktreePath);
      return path.join(path.dirname(configPath), 'ui-state.json');
    } catch {
      return undefined;
    }
  }

  private async loadUiState(worktreePath: string): Promise<void> {
    const filePath = await this.uiStatePath(worktreePath);
    if (filePath === undefined) {
      return;
    }
    try {
      const raw = JSON.parse(await fs.readFile(filePath, 'utf8')) as { pinnedServices?: unknown };
      if (Array.isArray(raw.pinnedServices)) {
        this.pinnedServices = raw.pinnedServices.filter(
          (item): item is string => typeof item === 'string' && item.length > 0,
        );
      }
    } catch {
      // Optional UI state file.
    }
  }

  private async saveUiState(worktreePath: string): Promise<void> {
    const filePath = await this.uiStatePath(worktreePath);
    if (filePath === undefined) {
      return;
    }
    try {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(
        filePath,
        `${JSON.stringify({ pinnedServices: this.pinnedServices }, null, 2)}\n`,
        'utf8',
      );
    } catch {
      // Best-effort UI preference persistence.
    }
  }

  async togglePin(serviceName: string): Promise<void> {
    if (this.pinnedServices.includes(serviceName)) {
      this.pinnedServices = this.pinnedServices.filter((name) => name !== serviceName);
    } else {
      this.pinnedServices = [...this.pinnedServices, serviceName];
    }
    const anchor = this.worktrees[0]?.path ?? this.repoPath;
    if (anchor !== undefined) {
      await this.saveUiState(anchor);
    }
    this.publish();
  }

  selectWorktree(worktreePath: string): void {
    if (this.worktrees.some((item) => item.path === worktreePath)) {
      this.selectedWorktreePath = worktreePath;
      this.publish();
    }
  }

  async editServiceCommand(worktreePath: string, serviceName: string): Promise<void> {
    const service = this.statuses
      .get(worktreePath)
      ?.services.find((item) => item.name === serviceName);
    if (this.host.promptInput === undefined) {
      await this.createConfig(worktreePath);
      return;
    }
    const nextCommand = await this.host.promptInput(
      `Command for "${serviceName}" (shared across all worktrees)`,
      service?.command ?? '',
      'e.g. npm run start -- --port ${PORT}',
    );
    if (nextCommand === undefined) {
      return;
    }
    const trimmed = nextCommand.trim();
    if (trimmed.length === 0) {
      this.host.notify('warning', 'Service command cannot be empty.');
      return;
    }
    await this.upsertConfiguredService(worktreePath, {
      name: serviceName,
      ...(service?.group === undefined ? {} : { group: service.group }),
      directory: service?.directory ?? '.',
      command: trimmed,
      portVariable: service?.portVariable ?? 'PORT',
      ...(service !== undefined && service.dependsOn.length > 0
        ? { dependsOn: service.dependsOn }
        : {}),
    });
    this.host.notify('info', `Updated "${serviceName}" command. Click Start/Restart to apply.`);
  }

  private async resolveWritableConfigPath(worktreePath: string): Promise<string> {
    const localOverridePath = path.join(worktreePath, '.branchdock.json');
    try {
      await fs.access(localOverridePath);
      return localOverridePath;
    } catch {
      return resolveRepoConfigPath(worktreePath);
    }
  }

  private async readConfigDocument(
    worktreePath: string,
    targetPath: string,
  ): Promise<Record<string, unknown>> {
    try {
      const existingText = await fs.readFile(targetPath, 'utf8');
      const parsed: unknown = JSON.parse(existingText);
      if (typeof parsed === 'object' && parsed !== null) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Fall back to starter/detected seed config.
    }
    return this.buildSeedConfig(worktreePath);
  }

  private async upsertConfiguredService(
    worktreePath: string,
    entry: {
      name: string;
      group?: string;
      directory: string;
      command: string;
      portVariable: string;
      dependsOn?: string[];
    },
  ): Promise<void> {
    let targetPath: string;
    try {
      targetPath = await this.resolveWritableConfigPath(worktreePath);
    } catch (error) {
      this.host.notify('error', formatError(error));
      return;
    }
    const doc = await this.readConfigDocument(worktreePath, targetPath);
    const servicesList = Array.isArray(doc['services'])
      ? (doc['services'] as Record<string, unknown>[])
      : [];
    const existing = servicesList.find((item) => item['name'] === entry.name);
    if (existing !== undefined) {
      existing['directory'] = entry.directory;
      existing['command'] = entry.command;
      existing['portVariable'] = entry.portVariable;
      if (entry.group !== undefined) {
        existing['group'] = entry.group;
      }
    } else {
      servicesList.push({
        name: entry.name,
        ...(entry.group === undefined ? {} : { group: entry.group }),
        directory: entry.directory,
        command: entry.command,
        portVariable: entry.portVariable,
        ...(entry.dependsOn !== undefined && entry.dependsOn.length > 0
          ? { dependsOn: entry.dependsOn }
          : {}),
      });
    }
    doc['services'] = servicesList;
    try {
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.writeFile(targetPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
      await this.reload();
    } catch (error) {
      this.host.notify('error', formatError(error));
    }
  }

  async addService(
    worktreePath: string,
    input: { name: string; directory: string; command: string; portVariable: string },
  ): Promise<void> {
    const name = input.name.trim();
    const command = input.command.trim();
    const directory = input.directory.trim() || '.';
    const portVariable = input.portVariable.trim() || 'PORT';
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name)) {
      this.host.notify(
        'error',
        'Service name must start with a letter or digit and use only letters, digits, "-" or "_".',
      );
      return;
    }
    if (command.length === 0) {
      this.host.notify('error', 'Service command cannot be empty.');
      return;
    }
    if (!this.pinnedServices.includes(name)) {
      this.pinnedServices = [...this.pinnedServices, name];
      await this.saveUiState(worktreePath);
    }
    await this.upsertConfiguredService(worktreePath, {
      name,
      directory,
      command,
      portVariable,
    });
    this.host.notify('info', `Added service "${name}" to shared repo config.`);
  }

  async removeService(worktreePath: string, serviceName: string): Promise<void> {
    let targetPath: string;
    try {
      targetPath = await this.resolveWritableConfigPath(worktreePath);
    } catch (error) {
      this.host.notify('error', formatError(error));
      return;
    }
    const doc = await this.readConfigDocument(worktreePath, targetPath);
    const servicesList = Array.isArray(doc['services'])
      ? (doc['services'] as Record<string, unknown>[])
      : [];
    doc['services'] = servicesList.filter((item) => item['name'] !== serviceName);
    this.pinnedServices = this.pinnedServices.filter((item) => item !== serviceName);
    await this.saveUiState(worktreePath);
    try {
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.writeFile(targetPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
      this.host.notify('info', `Removed "${serviceName}" from shared repo config.`);
      await this.reload();
    } catch (error) {
      this.host.notify('error', formatError(error));
    }
  }

  async openEnvFile(worktreePath: string): Promise<void> {
    const envPath = path.join(worktreePath, '.env.worktree.local');
    try {
      await fs.access(envPath);
    } catch {
      this.host.notify(
        'warning',
        'No .env.worktree.local generated yet. Start or prepare this worktree first.',
      );
      return;
    }
    await this.host.openFile?.(envPath);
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

  async runStart(providedPath?: string, serviceNames?: string[]): Promise<void> {
    await this.withTarget(providedPath, (target) => this.start(target, serviceNames));
  }

  async runStop(providedPath?: string, serviceNames?: string[]): Promise<void> {
    await this.withTarget(providedPath, (target) => this.stop(target, serviceNames));
  }

  async runRestart(providedPath?: string, serviceNames?: string[]): Promise<void> {
    await this.withTarget(providedPath, (target) => this.restart(target, serviceNames));
  }

  async runShowPorts(providedPath?: string): Promise<void> {
    await this.withTarget(providedPath, (target) => this.showPorts(target));
  }

  async runCreateConfig(providedPath?: string): Promise<void> {
    await this.withTarget(providedPath, (target) => this.createConfig(target));
  }

  async runSetupWizard(providedPath?: string): Promise<void> {
    const target =
      providedPath ??
      this.selectedWorktreePath ??
      this.currentWorktreePath ??
      this.worktrees[0]?.path;
    if (target !== undefined) {
      await this.setupWizard(target);
      return;
    }
    await this.withTarget(undefined, (picked) => this.setupWizard(picked));
  }

  async setupWizard(worktreePath: string): Promise<void> {
    const loaded = await loadWorktreeConfig(worktreePath);
    const detection = await detectPackageManager(worktreePath, loaded.config.packageManager);
    const discovered = await resolveServiceDefinitions(
      { ...loaded.config, services: [] },
      worktreePath,
      detection.packageManager,
    );

    const byName = new Map<string, ResolvedServiceDefinition>();
    for (const svc of discovered) {
      byName.set(svc.name, svc);
    }
    for (const svc of loaded.config.services) {
      byName.set(svc.name, {
        name: svc.name,
        ...(svc.group === undefined ? {} : { group: svc.group }),
        directory: svc.directory,
        command: svc.command,
        portVariable: svc.portVariable,
        ...(svc.portRange === undefined ? {} : { portRange: svc.portRange }),
        dependsOn: [...svc.dependsOn],
        healthCheck: svc.healthCheck ?? null,
        ...(svc.env === undefined ? {} : { env: { ...svc.env } }),
        source: 'config',
      });
    }
    const rawCandidates = [...byName.values()];
    const existingConfigNames = new Set(loaded.config.services.map((svc) => svc.name));
    const pinnedSet = new Set(this.pinnedServices);
    const isLikelyDefault = (svc: ResolvedServiceDefinition): boolean => {
      if (pinnedSet.has(svc.name) || existingConfigNames.has(svc.name)) {
        return true;
      }
      if (rawCandidates.length <= 4) {
        return true;
      }
      const lower = svc.name.toLowerCase();
      return !lower.startsWith('mcp') && (lower.endsWith('-dev') || lower === 'frontend-start');
    };

    const candidates: SetupWizardCandidate[] = rawCandidates.map((svc) => ({
      name: svc.name,
      ...(svc.group === undefined ? {} : { group: svc.group }),
      directory: svc.directory,
      command: svc.command,
      portVariable: svc.portVariable,
      ...(svc.portRange === undefined ? {} : { portRange: svc.portRange }),
      dependsOn: [...svc.dependsOn],
      selected: isLikelyDefault(svc),
    }));

    const configPath = await this.resolveWritableConfigPath(worktreePath);
    let hasExistingNodeModules = false;
    try {
      await fs.access(path.join(worktreePath, 'node_modules'));
      hasExistingNodeModules = true;
    } catch {
      hasExistingNodeModules = false;
    }

    this.selectedWorktreePath = worktreePath;
    this.wizardState = {
      worktreePath,
      worktreeLabel: this.nameFor(worktreePath),
      configPath,
      dependencyStrategy: loaded.config.dependencyStrategy,
      hasExistingNodeModules,
      candidates,
    };
    this.host.openDashboard?.();
    this.publish();
  }

  cancelSetupWizard(): void {
    if (this.wizardState !== null) {
      this.wizardState = null;
      this.publish();
    }
  }

  async completeSetupWizard(
    worktreePath: string,
    payload: {
      dependencyStrategy: DependencyStrategy;
      adoptExisting: boolean;
      launchMode: 'save' | 'prepare' | 'start';
      services: {
        name: string;
        group?: string;
        directory: string;
        command: string;
        portVariable: string;
        portRange?: string;
        dependsOn?: string[];
      }[];
    },
  ): Promise<void> {
    if (payload.services.length === 0) {
      this.host.notify('warning', 'Select at least one service before saving.');
      return;
    }

    const loaded = await loadWorktreeConfig(worktreePath);
    const targetPath = await this.resolveWritableConfigPath(worktreePath);
    const selectedSet = new Set(payload.services.map((s) => s.name));
    const configPayload = {
      dependencyStrategy: payload.dependencyStrategy,
      ports: loaded.config.ports,
      services: payload.services.map((svc) => {
        const deps = (svc.dependsOn ?? []).filter((d) => selectedSet.has(d));
        return {
          name: svc.name,
          ...(svc.group === undefined ? {} : { group: svc.group }),
          directory: svc.directory.trim() || '.',
          command: svc.command.trim(),
          portVariable: svc.portVariable.trim() || 'PORT',
          ...(svc.portRange === undefined ? {} : { portRange: svc.portRange }),
          ...(deps.length === 0 ? {} : { dependsOn: deps }),
        };
      }),
    };

    try {
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.writeFile(targetPath, `${JSON.stringify(configPayload, null, 2)}\n`, 'utf8');
    } catch (error) {
      this.host.notify('error', formatError(error));
      return;
    }

    const selectedNames = payload.services.map((s) => s.name);
    this.pinnedServices = [...selectedNames];
    await this.saveUiState(worktreePath);
    this.wizardState = null;
    this.selectedWorktreePath = worktreePath;

    if (payload.launchMode === 'prepare') {
      await this.prepare(
        worktreePath,
        payload.adoptExisting ? { adoptExistingDependencies: true } : {},
      );
      return;
    }
    if (payload.launchMode === 'start') {
      await this.prepareAndStart(worktreePath, {
        serviceNames: selectedNames,
        ...(payload.adoptExisting ? { adoptExistingDependencies: true } : {}),
      });
      return;
    }

    this.host.notify(
      'info',
      `Saved ${selectedNames.length} service(s) to shared config (${targetPath}).`,
    );
    await this.reload();
  }

  async runOpenTerminal(providedPath?: string, providedService?: string): Promise<void> {
    const selection = await this.resolveLogTarget(providedPath, providedService);
    if (selection === undefined) {
      return;
    }
    await this.openTerminal(selection.worktreePath, selection.serviceName);
  }

  async runOpenWorktreeTerminal(providedPath?: string): Promise<void> {
    await this.withTarget(providedPath, async (target) => {
      this.host.openWorktreeTerminal?.(target, this.nameFor(target));
    });
  }

  async openTerminal(
    worktreePath: string,
    serviceName: string,
    preserveFocus = false,
  ): Promise<void> {
    if (this.host.openServiceTerminal === undefined) {
      return;
    }
    const status = this.statuses.get(worktreePath);
    const port = status?.services.find((service) => service.name === serviceName)?.port ?? null;
    await this.host.openServiceTerminal(
      worktreePath,
      serviceName,
      this.nameFor(worktreePath),
      port,
      preserveFocus,
    );
  }

  private async openStartedTerminals(
    worktreePath: string,
    worktreeDisplayName: string,
    services: readonly { name: string; port: number | null; status: string }[],
  ): Promise<void> {
    if (
      this.host.openServiceTerminal === undefined ||
      this.host.shouldOpenTerminalOnStart?.() !== true
    ) {
      return;
    }
    const targets = services.filter(
      (service) => service.status === 'ready' || service.status === 'already-running' || service.status === 'failed',
    );
    if (targets.length === 0 || targets.length > 4) {
      return;
    }
    for (let index = 0; index < targets.length; index += 1) {
      const service = targets[index];
      if (service !== undefined) {
        await this.host.openServiceTerminal(
          worktreePath,
          service.name,
          worktreeDisplayName,
          service.port,
          index > 0,
        );
      }
    }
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

  private async withProgress<T>(title: string, task: () => Promise<T>): Promise<T> {
    if (this.host.withProgress !== undefined) {
      return this.host.withProgress(title, task);
    }
    return task();
  }

  private async runLogged(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      this.host.notify('error', formatError(error));
    } finally {
      await this.reload();
    }
  }

  private async handleConflictError(
    error: unknown,
    options: PrepareOptions,
    retry: (nextOptions: PrepareOptions) => Promise<void>,
  ): Promise<boolean> {
    if (
      !isWorktreeManagerError(error) ||
      error.code !== 'DEPENDENCY_CONFLICT' ||
      options.force === true ||
      options.adoptExistingDependencies === true ||
      !error.message.includes('node_modules') ||
      this.host.chooseAction === undefined
    ) {
      return false;
    }
    const chosen = await this.host.chooseAction('error', formatError(error), [
      ADOPT_EXISTING_ACTION,
      FORCE_REPLACE_ACTION,
    ]);
    if (chosen === ADOPT_EXISTING_ACTION) {
      await retry({ ...options, adoptExistingDependencies: true });
      return true;
    }
    if (chosen === FORCE_REPLACE_ACTION) {
      await retry({ ...options, force: true });
      return true;
    }
    return true;
  }

  async prepare(worktreePath: string, options: PrepareOptions = {}): Promise<void> {
    try {
      await this.withProgress(`Branchdock: Preparing ${this.nameFor(worktreePath)}...`, async () => {
        const result = await this.engine.prepareWorktree(worktreePath, options);
        this.host.notify(
          'info',
          `Prepared ${worktreeLabel(result.worktree)}: ${result.status}.`,
        );
        for (const warning of result.warnings) {
          this.host.notify('warning', warning);
        }
      });
    } catch (error) {
      const handled = await this.handleConflictError(error, options, (next) =>
        this.prepare(worktreePath, next),
      );
      if (!handled) {
        this.host.notify('error', formatError(error));
      }
    } finally {
      await this.reload();
    }
  }

  private buildSeedConfig(worktreePath: string): Record<string, unknown> {
    const existing = this.statuses.get(worktreePath)?.services ?? [];
    if (existing.length === 0) {
      return STARTER_CONFIG;
    }
    return {
      dependencyStrategy: 'auto',
      ports: STARTER_CONFIG.ports,
      services: existing.map((service) => ({
        name: service.name,
        ...(service.group === undefined ? {} : { group: service.group }),
        directory: service.directory,
        command: service.command,
        portVariable: service.portVariable,
        ...(service.dependsOn.length === 0 ? {} : { dependsOn: service.dependsOn }),
      })),
    };
  }

  async createConfig(worktreePath: string): Promise<void> {
    const localOverridePath = path.join(worktreePath, '.branchdock.json');
    let targetPath: string | undefined;
    try {
      await fs.access(localOverridePath);
      targetPath = localOverridePath;
    } catch {
      targetPath = undefined;
    }

    if (targetPath === undefined) {
      let sharedPath: string;
      try {
        sharedPath = await resolveRepoConfigPath(worktreePath);
      } catch (error) {
        this.host.notify('error', formatError(error));
        return;
      }
      targetPath = sharedPath;
      try {
        await fs.mkdir(path.dirname(sharedPath), { recursive: true });
        await fs.writeFile(
          sharedPath,
          `${JSON.stringify(this.buildSeedConfig(worktreePath), null, 2)}\n`,
          { encoding: 'utf8', flag: 'wx' },
        );
        this.host.notify(
          'info',
          `Created shared repo config at ${sharedPath} (applies to all worktrees, never tracked by Git).`,
        );
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST') {
          this.host.notify('error', formatError(error));
          return;
        }
      }
    }

    if (this.host.openFile !== undefined) {
      try {
        await this.host.openFile(targetPath);
      } catch (error) {
        this.host.notify('error', formatError(error));
      }
    }
    await this.reload();
  }

  private async notifyNoServices(worktreePath: string, name: string): Promise<void> {
    const message = `No services are defined for ${name}. Configure services for this repository (shared across all worktrees, not tracked by Git).`;
    if (this.host.chooseAction !== undefined) {
      const chosen = await this.host.chooseAction('warning', message, [CREATE_CONFIG_ACTION]);
      if (chosen === CREATE_CONFIG_ACTION) {
        await this.createConfig(worktreePath);
      }
      return;
    }
    this.host.notify('info', `No services are defined for ${name}.`);
  }

  async prepareAndStart(worktreePath: string, options: PrepareAndStartOptions = {}): Promise<void> {
    let emptyServices = false;
    let startedSummary:
      | {
          label: string;
          services: { name: string; port: number | null; status: string }[];
        }
      | undefined;
    try {
      await this.withProgress(
        `Branchdock: Preparing & starting ${this.nameFor(worktreePath)}...`,
        async () => {
          const result = await this.engine.prepareAndStart(worktreePath, options);
          if (result.services.length === 0) {
            emptyServices = true;
          } else {
            const label = worktreeLabel(result.preparation.worktree);
            startedSummary = { label, services: result.services };
            if (result.ready) {
              this.host.notify('info', `Prepared and started ${label}.`);
            }
          }
        },
      );
    } catch (error) {
      const handled = await this.handleConflictError(error, options, (next) =>
        this.prepareAndStart(worktreePath, { ...options, ...next }),
      );
      if (!handled) {
        this.host.notify('error', formatError(error));
      }
    } finally {
      await this.reload();
    }
    if (startedSummary !== undefined) {
      await this.openStartedTerminals(worktreePath, startedSummary.label, startedSummary.services);
    }
    if (emptyServices) {
      await this.notifyNoServices(worktreePath, this.nameFor(worktreePath));
    }
  }

  private async startLike(
    worktreePath: string,
    verb: 'Started' | 'Restarted',
    progressLabel: string,
    run: (
      path: string,
    ) => Promise<{ name: string; port: number | null; status: string; ready: boolean }[]>,
  ): Promise<void> {
    let emptyServices = false;
    let startedSummary:
      | {
          label: string;
          services: { name: string; port: number | null; status: string }[];
        }
      | undefined;
    await this.runLogged(async () => {
      const results = await this.withProgress(
        `Branchdock: ${progressLabel} ${this.nameFor(worktreePath)}...`,
        () => run(worktreePath),
      );
      const name = this.nameFor(worktreePath);
      if (results.length === 0) {
        emptyServices = true;
      } else {
        startedSummary = { label: name, services: results };
        if (results.every((result) => result.ready)) {
          this.host.notify('info', `${verb} ${results.length} service(s) for ${name}.`);
        }
      }
    });
    if (startedSummary !== undefined) {
      await this.openStartedTerminals(worktreePath, startedSummary.label, startedSummary.services);
    }
    if (emptyServices) {
      await this.notifyNoServices(worktreePath, this.nameFor(worktreePath));
    }
  }

  async start(worktreePath: string, serviceNames?: string[]): Promise<void> {
    const status = this.statuses.get(worktreePath);
    let targetNames = serviceNames;

    if (targetNames === undefined && status !== undefined && status.services.length > 0) {
      const availableNames = new Set(status.services.map((service) => service.name));
      const pinned = this.pinnedServices.filter((name) => availableNames.has(name));
      if (pinned.length > 0) {
        targetNames = pinned;
      } else if (status.services.length > 4 && this.host.pickServices !== undefined) {
        const picked = await this.host.pickServices(
          status.services.map((service) => ({
            label: service.name,
            description: `${service.directory === '.' ? '' : `${service.directory} · `}${service.command}`,
            name: service.name,
          })),
          `Select services to start for ${this.nameFor(worktreePath)} (saved as My Stack)`,
        );
        if (picked === undefined || picked.length === 0) {
          return;
        }
        this.pinnedServices = [...new Set([...this.pinnedServices, ...picked])];
        await this.saveUiState(worktreePath);
        targetNames = picked;
      }
    }

    if (status !== undefined && status.preparation.status !== 'ready') {
      const prepareOptions: PrepareAndStartOptions =
        targetNames === undefined ? {} : { serviceNames: targetNames };
      await this.prepareAndStart(worktreePath, prepareOptions);
      return;
    }
    await this.startLike(worktreePath, 'Started', 'Starting services for', (target) =>
      this.engine.startServices(target, targetNames),
    );
  }

  async restart(worktreePath: string, serviceNames?: string[]): Promise<void> {
    await this.startLike(worktreePath, 'Restarted', 'Restarting services for', (target) =>
      this.engine.restartServices(target, serviceNames),
    );
  }

  async stop(worktreePath: string, serviceNames?: string[]): Promise<void> {
    await this.runLogged(async () => {
      await this.withProgress(`Branchdock: Stopping services for ${this.nameFor(worktreePath)}...`, () =>
        this.engine.stopServices(worktreePath, serviceNames),
      );
      const scope =
        serviceNames === undefined || serviceNames.length === 0
          ? ''
          : ` (${serviceNames.length} selected)`;
      this.host.notify('info', `Stopped services for ${this.nameFor(worktreePath)}${scope}.`);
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
    this.selectedWorktreePath = worktreePath;
    const active: LogView = { worktreePath, serviceName, text: '', error: null };
    this.activeLog = active;
    this.host.updateDashboard(this.getDashboardState(), this.activeLog);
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
    if (action === 'toggleGrouping') {
      this.toggleGrouping();
      return;
    }
    if (action === 'cancelWizard') {
      this.cancelSetupWizard();
      return;
    }
    if (action === 'togglePin') {
      const name = typeof data['serviceName'] === 'string' ? data['serviceName'] : undefined;
      if (name !== undefined && name.length > 0) {
        await this.togglePin(name);
      }
      return;
    }
    if (action === 'copyText') {
      const text = typeof data['text'] === 'string' ? data['text'] : undefined;
      if (text !== undefined && text.length > 0) {
        await this.host.copyText?.(text);
        this.host.notify('info', `Copied to clipboard: ${text}`);
      }
      return;
    }
    const readString = (value: unknown): string | undefined =>
      typeof value === 'string' && value.length > 0 ? value : undefined;
    const readServiceNames = (value: unknown): string[] | undefined => {
      if (typeof value !== 'string' || value.length === 0) {
        return undefined;
      }
      const list = value
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
      return list.length > 0 ? list : undefined;
    };
    const worktreePath = readString(data['worktreePath']);
    const serviceName = readString(data['serviceName']);
    const serviceNames =
      readServiceNames(data['serviceNames']) ?? (serviceName === undefined ? undefined : [serviceName]);
    if (worktreePath === undefined) {
      if (
        action === 'prepare' ||
        action === 'forcePrepare' ||
        action === 'adoptPrepare' ||
        action === 'prepareAndStart' ||
        action === 'forcePrepareAndStart' ||
        action === 'adoptPrepareAndStart' ||
        action === 'createConfig' ||
        action === 'openWorktreeTerminal' ||
        action === 'openTerminal' ||
        action === 'start' ||
        action === 'stop' ||
        action === 'restart' ||
        action === 'open' ||
        action === 'logs'
      ) {
        this.host.notify('error', 'No worktree was selected.');
      }
      return;
    }
    switch (action) {
      case 'createConfig':
        await this.createConfig(worktreePath);
        return;
      case 'setupWizard':
        await this.setupWizard(worktreePath);
        return;
      case 'completeWizard': {
        const rawServices = Array.isArray(data['services']) ? data['services'] : [];
        const parsedServices = rawServices
          .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
          .map((item) => ({
            name: readString(item['name']) ?? '',
            ...(readString(item['group']) === undefined ? {} : { group: readString(item['group']) }),
            directory: readString(item['directory']) ?? '.',
            command: readString(item['command']) ?? '',
            portVariable: readString(item['portVariable']) ?? 'PORT',
            ...(readString(item['portRange']) === undefined ? {} : { portRange: readString(item['portRange']) }),
            dependsOn: Array.isArray(item['dependsOn'])
              ? item['dependsOn'].filter((d): d is string => typeof d === 'string')
              : [],
          }))
          .filter((item) => item.name.length > 0 && item.command.length > 0);
        const strategyRaw = readString(data['dependencyStrategy']);
        const strategy: DependencyStrategy =
          strategyRaw === 'symlink' || strategyRaw === 'cached-install' || strategyRaw === 'install'
            ? strategyRaw
            : 'auto';
        const modeRaw = readString(data['launchMode']);
        const launchMode: 'save' | 'prepare' | 'start' =
          modeRaw === 'save' || modeRaw === 'prepare' ? modeRaw : 'start';
        await this.completeSetupWizard(worktreePath, {
          dependencyStrategy: strategy,
          adoptExisting: data['adoptExisting'] === true,
          launchMode,
          services: parsedServices,
        });
        return;
      }
      case 'addService':
        await this.addService(worktreePath, {
          name: readString(data['serviceName']) ?? '',
          directory: readString(data['directory']) ?? '.',
          command: readString(data['command']) ?? '',
          portVariable: readString(data['portVariable']) ?? 'PORT',
        });
        return;
      case 'removeService':
        if (serviceName !== undefined) {
          await this.removeService(worktreePath, serviceName);
        }
        return;
      case 'openEnvFile':
        await this.openEnvFile(worktreePath);
        return;
      case 'prepare':
        await this.prepare(worktreePath);
        return;
      case 'forcePrepare':
        await this.prepare(worktreePath, { force: true });
        return;
      case 'adoptPrepare':
        await this.prepare(worktreePath, { adoptExistingDependencies: true });
        return;
      case 'prepareAndStart':
        await this.prepareAndStart(worktreePath);
        return;
      case 'forcePrepareAndStart':
        await this.prepareAndStart(worktreePath, { force: true });
        return;
      case 'adoptPrepareAndStart':
        await this.prepareAndStart(worktreePath, { adoptExistingDependencies: true });
        return;
      case 'selectWorktree':
        this.selectWorktree(worktreePath);
        return;
      case 'editCommand':
        if (serviceName === undefined) {
          this.host.notify('error', 'No service was selected.');
        } else {
          await this.editServiceCommand(worktreePath, serviceName);
        }
        return;
      case 'startStack':
        await this.start(worktreePath);
        return;
      case 'start':
        await this.start(worktreePath, serviceNames);
        return;
      case 'stop':
        await this.stop(worktreePath, serviceNames);
        return;
      case 'restart':
        await this.restart(worktreePath, serviceNames);
        return;
      case 'openWorktreeTerminal':
        this.host.openWorktreeTerminal?.(worktreePath, this.nameFor(worktreePath));
        return;
      case 'openTerminal':
        if (serviceName === undefined) {
          this.host.notify('error', 'No service was selected.');
        } else {
          await this.openTerminal(worktreePath, serviceName);
        }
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
