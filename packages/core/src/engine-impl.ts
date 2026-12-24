import { promises as fs } from 'node:fs';
import path from 'node:path';
import { loadWorktreeConfig } from './configuration/load.js';
import {
  resolvePortRangeKey,
  resolveServiceDefinitions,
} from './configuration/services.js';
import type { WorktreeManagerConfig } from './configuration/schema.js';
import { prepareDependencies } from './dependencies/manager.js';
import type {
  DependencyStrategy,
  PackageManager,
  ResolvedDependencyStrategy,
} from './dependencies/types.js';
import type { EngineOptions, WorktreeEnvironmentEngine } from './engine.js';
import {
  buildGeneratedEnvVariables,
  copyEnvironmentFiles,
  writeGeneratedEnvFile,
} from './environment/env-files.js';
import { WorktreeManagerError, isWorktreeManagerError, type ServiceError } from './errors.js';
import { createEventBus } from './events/bus.js';
import type { EngineEventBus } from './events/types.js';
import { createLogger } from './logging/logger.js';
import type { Logger } from './logging/types.js';
import { isPortBindable, synchronizePorts } from './ports/allocator.js';
import type { PortAllocation } from './ports/types.js';
import { interpolateCommand, tokenizeCommand } from './processes/command-line.js';
import { looksLikePortInUse, quickHealthCheck, waitForHealth } from './processes/health.js';
import { LogFollower, prepareLogFile, readLogTail, serviceLogFile } from './processes/logs.js';
import {
  checkProcessOwnership,
  commandSignature,
  defaultProcessInspector,
  type ProcessInspector,
} from './processes/ownership.js';
import {
  expandWithDependencies,
  expandWithDependents,
  expandWithNeighborhood,
} from './processes/service-graph.js';
import { spawnDetachedService, type SpawnDetachedResult } from './processes/spawn.js';
import { terminateProcessTree } from './processes/terminate.js';
import type { ManagedProcessRecord, LogOptions, ServiceRuntimeStatus } from './processes/types.js';
import { resolveLockOptions, type ResolvedLockManagerOptions } from './state/locks.js';
import { openRepositoryContext, type RepoContext } from './state/repository.js';
import type { WorktreeRow } from './state/schema.js';
import { rowToWorktree, type StoredService } from './state/store.js';
import { errorMessage, delay, throwIfAborted } from './util/async.js';
import {
  canonicalizePath,
  isPathInside,
  pathExists,
  worktreeIdForPath,
} from './util/paths.js';
import { listRegisteredWorktrees, type RegisteredWorktrees } from './worktree/discovery.js';
import { resolveGitCommonDir } from './worktree/git.js';
import type {
  CleanupError,
  CleanupResult,
  PrepareAndStartOptions,
  PrepareAndStartResult,
  PrepareOptions,
  PreparationResult,
  RemovedWorktree,
  ServiceResult,
  ServiceStatus,
  StoppedProcess,
  Worktree,
  WorktreeEnvironmentStatus,
} from './worktree/types.js';

const VALID_DEPENDENCY_STRATEGIES = new Set(['auto', 'symlink', 'cached-install', 'install']);
const MAX_PORT_CONFLICT_ATTEMPTS = 3;

function stripAnsi(value: string): string {
  return value.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

function urlsForPort(port: number | null): string[] {
  return port === null ? [] : [`http://localhost:${port}`];
}

function serviceFingerprint(services: readonly StoredService[]): string {
  return JSON.stringify(
    services.map((service) => ({
      name: service.name,
      group: service.group ?? null,
      ordinal: service.ordinal,
      directory: service.directory,
      command: service.command,
      rangeKey: service.rangeKey,
      portVariable: service.portVariable,
      dependsOn: service.dependsOn,
      healthCheck: service.healthCheck,
      source: service.source,
      port: service.port,
    })),
  );
}

interface PreparedServiceRow extends StoredService {
  port: number | null;
}

class CoreEngine implements WorktreeEnvironmentEngine {
  private readonly logger: Logger;
  private readonly events: EngineEventBus;
  private readonly now: () => Date;
  private readonly lockOptions: ResolvedLockManagerOptions;
  private readonly stopGraceMs: number;
  private readonly inspector: ProcessInspector;
  private readonly bindCheck: (port: number) => Promise<boolean>;

  constructor(options: EngineOptions = {}) {
    this.logger = options.logger ?? createLogger();
    this.events = options.events ?? createEventBus();
    this.now = options.clock ?? (() => new Date());
    this.lockOptions = resolveLockOptions(options.lock);
    this.stopGraceMs = options.stopGraceMs ?? 5000;
    this.inspector = defaultProcessInspector;
    this.bindCheck = isPortBindable;
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private async openContext(startPath: string): Promise<{ ctx: RepoContext; canonicalStart: string }> {
    const canonicalStart = await canonicalizePath(startPath);
    const commonDir = await resolveGitCommonDir(canonicalStart);
    const ctx = await openRepositoryContext(commonDir, {
      lockOptions: this.lockOptions,
      now: this.now,
    });
    return { ctx, canonicalStart };
  }

  private findRegisteredWorktree(registered: RegisteredWorktrees, canonicalPath: string): Worktree {
    const found = registered.worktrees.find((worktree) => worktree.path === canonicalPath);
    if (found === undefined) {
      throw new WorktreeManagerError(
        'WORKTREE_NOT_REGISTERED',
        `Path is not a registered Git worktree: ${canonicalPath}`,
        { details: { path: canonicalPath } },
      );
    }
    return found;
  }

  private async resolveReferenceWorktree(
    registered: RegisteredWorktrees,
    target: Worktree,
    config: WorktreeManagerConfig,
    overridePath: string | undefined,
  ): Promise<Worktree> {
    const primary = registered.worktrees.find((worktree) => worktree.isMain) ?? registered.worktrees[0];
    const base = primary?.path ?? target.path;
    const raw = overridePath ?? config.referenceWorktree;
    const resolvedPath =
      raw === undefined ? base : path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(base, raw);

    let canonicalRef: string;
    try {
      canonicalRef = await fs.realpath(resolvedPath);
    } catch (error) {
      throw new WorktreeManagerError(
        'REFERENCE_WORKTREE_NOT_FOUND',
        `Reference worktree not found: ${resolvedPath}`,
        { cause: error, details: { path: resolvedPath } },
      );
    }
    const found = registered.worktrees.find((worktree) => worktree.path === canonicalRef);
    if (found === undefined) {
      throw new WorktreeManagerError(
        'REFERENCE_WORKTREE_NOT_FOUND',
        `Reference path is not a registered Git worktree: ${canonicalRef}`,
        { details: { path: canonicalRef } },
      );
    }
    return found;
  }

  private assertPrepared(row: WorktreeRow | null, worktreePath: string): asserts row is WorktreeRow {
    if (row === null || row.preparation_status !== 'ready') {
      throw new WorktreeManagerError(
        'WORKTREE_NOT_PREPARED',
        `Worktree is not prepared: ${worktreePath}. Run prepareWorktree or prepareAndStart first.`,
        { details: { path: worktreePath, status: row?.preparation_status ?? 'unknown' } },
      );
    }
  }

  private emitProgress(
    worktreeId: string,
    step: 'worktree' | 'config' | 'dependencies' | 'environment' | 'ports' | 'services',
    status: 'started' | 'done' | 'skipped' | 'failed',
    message?: string,
  ): void {
    this.events.emit('prepare:progress', {
      worktreeId,
      step,
      status,
      ...(message === undefined ? {} : { message }),
    });
  }

  private async syncConfiguredServicesLocked(params: {
    ctx: RepoContext;
    target: Worktree;
    config: WorktreeManagerConfig;
    packageManager: PackageManager;
    alwaysWriteEnv: boolean;
    signal?: AbortSignal;
    onPortsStart?: () => void;
  }): Promise<{
    services: StoredService[];
    allocations: PortAllocation[];
    envByService: Map<string, Record<string, string>>;
    portsChanged: boolean;
    servicesChanged: boolean;
    generated: Awaited<ReturnType<typeof writeGeneratedEnvFile>> | null;
  }> {
    const { ctx, target, config, packageManager, alwaysWriteEnv, signal } = params;
    const worktreeId = target.id;
    const definitions = await resolveServiceDefinitions(config, target.path, packageManager);
    const resolvedDefinitions = definitions.map((definition) => ({
      ...definition,
      rangeKey: resolvePortRangeKey(definition.name, definition.portRange, config.ports.ranges),
    }));
    const envByService = new Map<string, Record<string, string>>();
    for (const definition of resolvedDefinitions) {
      if (definition.env !== undefined) {
        envByService.set(definition.name, definition.env);
      }
    }

    const previousAllocations = ctx.store.listPortAllocations(worktreeId);
    const existingServicesBefore = serviceFingerprint(
      this.withPorts(ctx.store.listServices(worktreeId), previousAllocations),
    );

    params.onPortsStart?.();
    let portsChanged = false;
    let allocations: PortAllocation[] = [];
    await ctx.locks.withLock(
      'state',
      async () => {
        throwIfAborted(signal);
        allocations = await synchronizePorts({
          store: ctx.store,
          worktreeId,
          ranges: config.ports.ranges,
          services: resolvedDefinitions.map((definition) => ({
            serviceName: definition.name,
            rangeKey: definition.rangeKey,
          })),
          isBindable: this.bindCheck,
          now: this.now,
          ...(signal === undefined ? {} : { signal }),
          onAllocated: (allocation) => {
            portsChanged = true;
            this.events.emit('port:allocated', allocation);
          },
          onReleased: (allocation) => {
            portsChanged = true;
            this.events.emit('port:released', {
              worktreeId,
              serviceName: allocation.serviceName,
              port: allocation.port,
            });
          },
        });
      },
      { signal },
    );

    const newServices: StoredService[] = resolvedDefinitions.map((definition, index) => {
      const allocation = allocations.find((item) => item.serviceName === definition.name);
      return {
        name: definition.name,
        ...(definition.group === undefined ? {} : { group: definition.group }),
        ordinal: index,
        directory: definition.directory,
        command: definition.command,
        rangeKey: definition.rangeKey,
        portVariable: definition.portVariable,
        dependsOn: definition.dependsOn,
        healthCheck: definition.healthCheck,
        source: definition.source,
        port: allocation?.port ?? null,
      };
    });

    const servicesChanged = existingServicesBefore !== serviceFingerprint(newServices);
    if (servicesChanged || alwaysWriteEnv) {
      ctx.store.replaceServices(worktreeId, newServices);
    }

    let generated: Awaited<ReturnType<typeof writeGeneratedEnvFile>> | null = null;
    if (alwaysWriteEnv || portsChanged) {
      const variables = buildGeneratedEnvVariables({
        worktreeId,
        worktreePath: target.path,
        branch: target.branch,
        services: newServices.map((service) => ({
          name: service.name,
          portVariable: service.portVariable,
          port: service.port,
        })),
      });
      generated = await writeGeneratedEnvFile({
        worktreePath: target.path,
        commonDir: ctx.commonDir,
        generatedEnvFile: config.environment.generatedEnvFile,
        variables,
        now: this.now,
      });
    }

    return {
      services: newServices,
      allocations,
      envByService,
      portsChanged,
      servicesChanged,
      generated,
    };
  }

  private withPorts(services: readonly StoredService[], allocations: readonly PortAllocation[]): PreparedServiceRow[] {
    const byName = new Map(allocations.map((allocation) => [allocation.serviceName, allocation.port]));
    return services.map((service) => ({ ...service, port: byName.get(service.name) ?? null }));
  }

  private chooseDependencyStrategy(options: PrepareOptions, config: WorktreeManagerConfig): DependencyStrategy {
    const requested = options.dependencyStrategy ?? config.dependencyStrategy;
    if (!VALID_DEPENDENCY_STRATEGIES.has(requested)) {
      throw new WorktreeManagerError('CONFIG_INVALID', `Unknown dependency strategy: ${String(requested)}`);
    }
    return requested;
  }

  // --------------------------------------------------------------- discovery

  async discoverWorktrees(repoPath?: string, options: { signal?: AbortSignal } = {}): Promise<Worktree[]> {
    throwIfAborted(options.signal);
    const startPath = repoPath ?? process.cwd();
    const { ctx, canonicalStart } = await this.openContext(startPath);
    try {
      return await ctx.locks.withLock(
        'state',
        async () => {
          throwIfAborted(options.signal);
          const registered = await listRegisteredWorktrees(canonicalStart);
          for (const worktree of registered.worktrees) {
            ctx.store.upsertWorktree(worktree);
          }
          const registeredIds = new Set(registered.worktrees.map((worktree) => worktree.id));
          for (const row of ctx.store.listWorktrees()) {
            if (!registeredIds.has(row.id) && row.preparation_status !== 'stale') {
              ctx.store.setPreparationStatus(row.id, 'stale');
              this.events.emit('worktree:stale', {
                worktreeId: row.id,
                path: row.canonical_path,
                reason: 'not-registered',
              });
            }
          }
          return registered.worktrees.map((worktree) => {
            const row = ctx.store.getWorktreeByPath(worktree.path);
            const result: Worktree = {
              ...worktree,
              referenceWorktreeId: row?.reference_worktree_id ?? worktree.referenceWorktreeId,
            };
            this.events.emit('worktree:discovered', { worktree: result });
            return result;
          });
        },
        { signal: options.signal },
      );
    } finally {
      ctx.close();
    }
  }

  // ----------------------------------------------------------------- prepare

  async prepareWorktree(worktreePath: string, options: PrepareOptions = {}): Promise<PreparationResult> {
    throwIfAborted(options.signal);
    const { ctx, canonicalStart } = await this.openContext(worktreePath);
    try {
      const worktreeId = worktreeIdForPath(canonicalStart);
      return await ctx.locks.withLock(
        `worktree-${worktreeId}`,
        () => this.prepareWorktreeLocked(ctx, canonicalStart, options),
        { signal: options.signal },
      );
    } finally {
      ctx.close();
    }
  }

  private async prepareWorktreeLocked(
    ctx: RepoContext,
    canonicalStart: string,
    options: PrepareOptions,
  ): Promise<PreparationResult> {
    const startedAt = Date.now();
    const signal = options.signal;
    throwIfAborted(signal);

    const registered = await listRegisteredWorktrees(canonicalStart);
    const target = this.findRegisteredWorktree(registered, canonicalStart);
    const worktreeId = target.id;

    for (const worktree of registered.worktrees) {
      ctx.store.upsertWorktree(worktree);
    }
    const rowBefore = ctx.store.getWorktreeByPath(target.path);
    const wasReady = rowBefore?.preparation_status === 'ready';
    ctx.store.setPreparing(worktreeId);
    this.emitProgress(worktreeId, 'worktree', 'done');

    try {
      const loaded = await loadWorktreeConfig(target.path, ctx.commonDir);
      const config = loaded.config;
      this.emitProgress(worktreeId, 'config', 'done');

      const reference = await this.resolveReferenceWorktree(
        registered,
        target,
        config,
        options.referenceWorktreePath,
      );
      ctx.store.updateReferenceWorktree(worktreeId, reference.id);
      const referenceRow = ctx.store.getWorktreeById(reference.id);

      const requestedStrategy = this.chooseDependencyStrategy(options, config);
      this.emitProgress(worktreeId, 'dependencies', 'started');
      const dependency = await prepareDependencies({
        targetPath: target.path,
        referencePath: reference.path,
        targetRow: rowBefore,
        referenceRow,
        config,
        requested: requestedStrategy,
        force: options.force === true,
        adoptExisting: options.adoptExistingDependencies === true,
        ...(signal === undefined ? {} : { signal }),
        logger: this.logger,
      });
      this.emitProgress(worktreeId, 'dependencies', 'done');
      this.events.emit('dependency:prepared', {
        worktreeId,
        strategy: dependency.result.decision.strategy,
        status: dependency.result.status,
        rationale: dependency.result.decision.rationale,
      });

      this.emitProgress(worktreeId, 'environment', 'started');
      const copied = await copyEnvironmentFiles({
        targetPath: target.path,
        referencePath: reference.path,
        environment: config.environment,
        ...(signal === undefined ? {} : { signal }),
      });

      const synced = await this.syncConfiguredServicesLocked({
        ctx,
        target,
        config,
        packageManager: dependency.packageManager,
        alwaysWriteEnv: true,
        ...(signal === undefined ? {} : { signal }),
        onPortsStart: () => this.emitProgress(worktreeId, 'ports', 'started'),
      });
      this.emitProgress(worktreeId, 'ports', 'done');

      const {
        services: newServices,
        allocations,
        portsChanged,
        servicesChanged,
        generated,
      } = synced;
      if (generated === null) {
        throw new WorktreeManagerError('STATE_ERROR', 'Generated environment file result is missing.');
      }
      const preparedAt = this.nowIso();
      const nodeModulesKind = dependency.nodeModulesKind;
      ctx.store.setReady(worktreeId, {
        packageManager: dependency.packageManager,
        dependencyStrategy: dependency.result.decision.strategy as ResolvedDependencyStrategy,
        dependencyRationale: dependency.result.decision.rationale,
        dependencyFingerprint: dependency.result.decision.fingerprint.combined,
        nodeModulesKind,
        generatedEnvFile: generated.generatedEnvFile,
        preparedAt,
      });

      this.events.emit('environment:prepared', {
        worktreeId,
        copiedFiles: copied.copiedFiles,
        generatedEnvFile: generated.generatedEnvFile,
      });
      this.emitProgress(worktreeId, 'services', 'done');
      this.emitProgress(worktreeId, 'environment', 'done');

      const changed =
        !wasReady ||
        dependency.result.status !== 'already-satisfied' ||
        copied.copiedFiles.length > 0 ||
        generated.changed ||
        servicesChanged ||
        portsChanged;

      const resultWorktree: Worktree = { ...target, referenceWorktreeId: reference.id };
      this.events.emit('worktree:prepared', {
        worktreeId,
        path: target.path,
        packageManager: dependency.packageManager,
        dependencyStrategy: dependency.result.decision.strategy,
        ports: allocations,
      });

      return {
        worktree: resultWorktree,
        status: changed ? 'prepared' : 'already-prepared',
        configSource: loaded.source,
        dependencies: dependency.result,
        environment: {
          copiedFiles: copied.copiedFiles,
          skippedFiles: copied.skippedFiles,
          generatedEnvFile: generated.generatedEnvFile,
          generatedEnvVariables: generated.variables,
          gitExcludeUpdated: generated.gitExcludeUpdated,
        },
        ports: allocations,
        services: newServices.map((service) => ({
          name: service.name,
          ...(service.group === undefined ? {} : { group: service.group }),
          directory: service.directory,
          command: service.command,
          rangeKey: service.rangeKey,
          portVariable: service.portVariable,
          dependsOn: service.dependsOn,
          healthCheck: service.healthCheck,
          source: service.source,
          port: service.port,
        })),
        warnings: dependency.result.warnings,
        durationMs: Date.now() - startedAt,
      };
    } catch (error) {
      ctx.store.setError(worktreeId, errorMessage(error));
      this.emitProgress(
        worktreeId,
        'services',
        'failed',
        errorMessage(error),
      );
      throw error;
    }
  }

  // --------------------------------------------------------------- lifecycle

  async prepareAndStart(
    worktreePath: string,
    options: PrepareAndStartOptions = {},
  ): Promise<PrepareAndStartResult> {
    const startedAt = Date.now();
    const preparation = await this.prepareWorktree(worktreePath, options);
    const services = await this.startServices(
      worktreePath,
      options.serviceNames,
      options.signal === undefined ? {} : { signal: options.signal },
    );
    return {
      preparation,
      services,
      ready: services.every((service) => service.ready),
      failedServices: services.filter((service) => service.status === 'failed').map((service) => service.name),
      blockedServices: services.filter((service) => service.status === 'blocked').map((service) => service.name),
      durationMs: Date.now() - startedAt,
    };
  }

  async startServices(
    worktreePath: string,
    serviceNames?: string[],
    options: { signal?: AbortSignal } = {},
  ): Promise<ServiceResult[]> {
    const signal = options.signal;
    throwIfAborted(signal);
    const { ctx, canonicalStart } = await this.openContext(worktreePath);
    try {
      const worktreeId = worktreeIdForPath(canonicalStart);
      return await ctx.locks.withLock(
        `worktree-${worktreeId}`,
        () => this.startServicesLocked(ctx, canonicalStart, serviceNames, signal),
        { signal },
      );
    } finally {
      ctx.close();
    }
  }

  private async startServicesLocked(
    ctx: RepoContext,
    canonicalStart: string,
    serviceNames: string[] | undefined,
    signal: AbortSignal | undefined,
  ): Promise<ServiceResult[]> {
    throwIfAborted(signal);
    const registered = await listRegisteredWorktrees(canonicalStart);
    const target = this.findRegisteredWorktree(registered, canonicalStart);
    for (const worktree of registered.worktrees) {
      ctx.store.upsertWorktree(worktree);
    }
    const row = ctx.store.getWorktreeByPath(target.path);
    this.assertPrepared(row, target.path);
    const { config } = await loadWorktreeConfig(target.path, ctx.commonDir);
    const synced = await this.syncConfiguredServicesLocked({
      ctx,
      target,
      config,
      packageManager: row.package_manager ?? 'npm',
      alwaysWriteEnv: false,
      ...(signal === undefined ? {} : { signal }),
    });

    const definitions: PreparedServiceRow[] = synced.services;
    await this.reconcileProcesses(ctx, target.id, signal);
    const requested = expandWithDependencies(definitions, serviceNames);
    if (requested.length === 0) {
      return [];
    }

    const processes = new Map(ctx.store.listProcesses(target.id).map((record) => [record.serviceName, record]));
    const activeNames = new Set<string>();
    for (const service of definitions) {
      const record = processes.get(service.name);
      // reconcileProcesses already cleared dead and reused PIDs.
      if (record !== undefined && (record.status === 'running' || record.status === 'starting')) {
        activeNames.add(service.name);
      }
    }
    const newStarts = requested.filter((name) => !activeNames.has(name)).length;
    if (activeNames.size + newStarts > config.maxConcurrentServices) {
      throw new WorktreeManagerError(
        'SERVICE_LIMIT_EXCEEDED',
        `Starting ${newStarts} service(s) with ${activeNames.size} already running exceeds maxConcurrentServices (${config.maxConcurrentServices}).`,
        {
          details: {
            running: activeNames.size,
            requestedNew: newStarts,
            maxConcurrentServices: config.maxConcurrentServices,
          },
        },
      );
    }

    const results = new Map<string, ServiceResult>();
    const portsByService = new Map<string, number | null>(
      definitions.map((service) => [service.name, service.port]),
    );
    const logFileFor = (serviceName: string): string =>
      serviceLogFile(ctx.logsDir, target.id, serviceName);
    const envByService = synced.envByService;

    for (const name of requested) {
      throwIfAborted(signal);
      const service = definitions.find((item) => item.name === name);
      if (service === undefined) {
        continue;
      }
      const failedDependency = service.dependsOn.find((dependency) => {
        const dependencyResult = results.get(dependency);
        return dependencyResult !== undefined && !dependencyResult.ready;
      });
      if (failedDependency !== undefined) {
        const error: ServiceError = {
          code: 'SERVICE_DEPENDENCY_FAILED',
          message: `Blocked because dependency "${failedDependency}" is not ready.`,
        };
        results.set(name, {
          name,
          status: 'blocked',
          ready: false,
          port: portsByService.get(name) ?? null,
          portVariable: service.portVariable,
          urls: urlsForPort(portsByService.get(name) ?? null),
          pid: null,
          logFile: logFileFor(name),
          error,
          warnings: [],
        });
        this.events.emit('service:failed', {
          worktreeId: target.id,
          serviceName: name,
          code: error.code,
          message: error.message,
        });
        continue;
      }

      const existing = processes.get(name);
      if (existing !== undefined && (existing.status === 'running' || existing.status === 'starting')) {
        const ownership = await checkProcessOwnership(existing, this.inspector);
        if (ownership === 'owned') {
          const port = portsByService.get(name) ?? existing.port ?? null;
          const health = await quickHealthCheck({
            healthCheck: service.healthCheck,
            port,
            logFollower: new LogFollower(logFileFor(name)),
            timeoutMs: 1500,
          });
          if (health === 'healthy' || health === 'not-applicable') {
            results.set(name, {
              name,
              status: 'already-running',
              ready: true,
              port,
              portVariable: service.portVariable,
              urls: urlsForPort(port),
              pid: existing.pid,
              logFile: logFileFor(name),
              error: null,
              warnings: [],
            });
            continue;
          }
          const error: ServiceError = {
            code: 'SERVICE_HEALTH_TIMEOUT',
            message: 'Service is already running but did not pass its readiness check.',
          };
          results.set(name, {
            name,
            status: 'failed',
            ready: false,
            port,
            portVariable: service.portVariable,
            urls: urlsForPort(port),
            pid: existing.pid,
            logFile: logFileFor(name),
            error,
            warnings: [],
          });
          this.events.emit('service:failed', {
            worktreeId: target.id,
            serviceName: name,
            code: error.code,
            message: error.message,
          });
          continue;
        }
        if (ownership === 'dead') {
          ctx.store.updateProcessStatus(target.id, name, 'failed', { exitedAt: this.nowIso() });
        } else {
          ctx.store.deleteProcess(target.id, name);
        }
      }

      const started = await this.startOneService({
        ctx,
        target,
        service,
        definitions,
        portsByService,
        logFileFor,
        serviceEnv: envByService.get(service.name),
        config,
        ...(signal === undefined ? {} : { signal }),
      });
      results.set(name, started.result);
      if (started.result.port !== null) {
        portsByService.set(name, started.result.port);
      }
    }

    return requested
      .map((name) => results.get(name))
      .filter((result): result is ServiceResult => result !== undefined);
  }

  private async buildServiceEnvironment(
    target: Worktree,
    service: StoredService,
    port: number | null,
    serviceEnv: Record<string, string> | undefined,
  ): Promise<{ env: NodeJS.ProcessEnv; argv: string[] }> {
    const variables: Record<string, string> = {
      WORKTREE_PATH: target.path,
      WORKTREE_ID: target.id,
      WORKTREE_BRANCH: target.branch ?? '',
      SERVICE_NAME: service.name,
    };
    if (port !== null) {
      variables.PORT = String(port);
      variables[service.portVariable] = String(port);
    }
    const argv = interpolateCommand(tokenizeCommand(service.command), variables);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(serviceEnv ?? {}),
      BRANCHDOCK_WORKTREE_ID: target.id,
      BRANCHDOCK_WORKTREE_PATH: target.path,
      BRANCHDOCK_BRANCH: target.branch ?? '',
      BRANCHDOCK_SERVICE_NAME: service.name,
    };
    if (port !== null) {
      env[service.portVariable] = String(port);
    }
    return { env, argv };
  }

  private async resolveServiceDirectory(target: Worktree, service: StoredService): Promise<string> {
    const candidate =
      service.directory === '.' ? target.path : path.resolve(target.path, service.directory);
    if (!isPathInside(target.path, candidate)) {
      throw new WorktreeManagerError(
        'CONFIG_INVALID',
        `Service "${service.name}" directory must stay inside the worktree: ${service.directory}`,
      );
    }
    let realDir: string;
    let realRoot: string;
    try {
      [realDir, realRoot] = await Promise.all([fs.realpath(candidate), fs.realpath(target.path)]);
    } catch (error) {
      throw new WorktreeManagerError(
        'SERVICE_START_FAILED',
        `Service "${service.name}" directory does not exist: ${service.directory}`,
        { cause: error },
      );
    }
    if (!isPathInside(realRoot, realDir)) {
      throw new WorktreeManagerError(
        'CONFIG_INVALID',
        `Service "${service.name}" directory resolves outside the worktree: ${service.directory}`,
      );
    }
    const stats = await fs.stat(realDir);
    if (!stats.isDirectory()) {
      throw new WorktreeManagerError(
        'SERVICE_START_FAILED',
        `Service "${service.name}" directory is not a directory: ${service.directory}`,
      );
    }
    return realDir;
  }

  private failedResult(
    service: StoredService,
    port: number | null,
    logFile: string,
    error: ServiceError,
    pid: number | null = null,
  ): ServiceResult {
    return {
      name: service.name,
      status: 'failed',
      ready: false,
      port,
      portVariable: service.portVariable,
      urls: urlsForPort(port),
      pid,
      logFile,
      error,
      warnings: [],
    };
  }

  private async startOneService(params: {
    ctx: RepoContext;
    target: Worktree;
    service: StoredService;
    definitions: readonly StoredService[];
    portsByService: Map<string, number | null>;
    logFileFor: (serviceName: string) => string;
    serviceEnv: Record<string, string> | undefined;
    config: WorktreeManagerConfig;
    signal?: AbortSignal;
  }): Promise<{ ready: boolean; result: ServiceResult }> {
    const { ctx, target, service, definitions, portsByService, logFileFor, config, signal } = params;
    const logFile = logFileFor(service.name);
    let spawned: SpawnDetachedResult | null = null;
    let record: ManagedProcessRecord | null = null;
    let lastError: ServiceError = {
      code: 'SERVICE_START_FAILED',
      message: 'Service failed to start.',
    };

    try {
      for (let attempt = 1; attempt <= MAX_PORT_CONFLICT_ATTEMPTS; attempt += 1) {
        throwIfAborted(signal);
        spawned = null;
        record = null;
        const port = portsByService.get(service.name) ?? null;

        let cwd: string;
        try {
          cwd = await this.resolveServiceDirectory(target, service);
        } catch (error) {
          const code = isWorktreeManagerError(error) ? error.code : 'SERVICE_START_FAILED';
          const message = errorMessage(error);
          lastError = { code, message };
          this.events.emit('service:failed', {
            worktreeId: target.id,
            serviceName: service.name,
            code,
            message,
          });
          return { ready: false, result: this.failedResult(service, port, logFile, lastError) };
        }

        let env: NodeJS.ProcessEnv;
        let argv: string[];
        try {
                    const built = await this.buildServiceEnvironment(target, service, port, params.serviceEnv);
          env = built.env;
          argv = built.argv;
        } catch (error) {
          const code = isWorktreeManagerError(error) ? error.code : 'CONFIG_INVALID';
          const message = errorMessage(error);
          lastError = { code, message };
          this.events.emit('service:failed', {
            worktreeId: target.id,
            serviceName: service.name,
            code,
            message,
          });
          return { ready: false, result: this.failedResult(service, port, logFile, lastError) };
        }

        try {
          await prepareLogFile(logFile);
          const follower = new LogFollower(logFile);
          await follower.seekToEnd();

          const child = await spawnDetachedService({ argv, cwd, env, logFile });
          spawned = child;
          let startToken = await this.inspector.getStartToken(child.pid);
          if (startToken === null && child.isAlive()) {
            await delay(50, signal);
            startToken = await this.inspector.getStartToken(child.pid);
          }
          if (startToken === null) {
            if (child.isAlive()) {
              try {
                child.child.kill('SIGKILL');
              } catch {
                // Already gone.
              }
            }
            const exitCode = child.exitInfo()?.code ?? null;
            ctx.store.upsertProcess({
              worktreeId: target.id,
              serviceName: service.name,
              pid: child.pid,
              pgid: child.pgid,
              startToken: '',
              commandSignature: commandSignature(argv, cwd),
              command: argv.join(' '),
              directory: cwd,
              port,
              logFile,
              status: 'failed',
              exitCode,
              startedAt: this.nowIso(),
              exitedAt: this.nowIso(),
            });
            const earlyLog = await follower.readNewText().catch(() => '');
            if (
              looksLikePortInUse(earlyLog) &&
              port !== null &&
              attempt < MAX_PORT_CONFLICT_ATTEMPTS
            ) {
              await this.reallocatePortAfterConflict({
                ctx,
                target,
                service,
                definitions,
                portsByService,
                previousPort: port,
                attempt,
                config,
                logFileFor,
                ...(signal === undefined ? {} : { signal }),
              });
              continue;
            }
            lastError = looksLikePortInUse(earlyLog)
              ? {
                  code: 'PORT_CONFLICT',
                  message: `Port ${port} remained in use after ${MAX_PORT_CONFLICT_ATTEMPTS} attempts.`,
                }
              : {
                  code: 'SERVICE_START_FAILED',
                  message: 'Could not read the process start token; the service exited immediately.',
                };
            this.events.emit('service:failed', {
              worktreeId: target.id,
              serviceName: service.name,
              code: lastError.code,
              message: lastError.message,
            });
            return { ready: false, result: this.failedResult(service, port, logFile, lastError) };
          }

          const startedAt = this.nowIso();
          record = {
            worktreeId: target.id,
            serviceName: service.name,
            pid: child.pid,
            pgid: child.pgid,
            startToken,
            commandSignature: commandSignature(argv, cwd),
            command: argv.join(' '),
            directory: cwd,
            port,
            logFile,
            status: 'starting',
            exitCode: null,
            startedAt,
            exitedAt: null,
          };
          ctx.store.upsertProcess(record);
          this.events.emit('service:starting', {
            worktreeId: target.id,
            serviceName: service.name,
            port,
          });

          const readiness = await waitForHealth({
            healthCheck: service.healthCheck,
            port,
            isAlive: child.isAlive,
            logFollower: follower,
            ...(signal === undefined ? {} : { signal }),
          });

          if (readiness.ready) {
            ctx.store.updateProcessStatus(target.id, service.name, 'running');
            const urls = urlsForPort(port);
            this.events.emit('service:started', {
              worktreeId: target.id,
              serviceName: service.name,
              pid: child.pid,
              port,
              urls,
            });
            this.events.emit('service:ready', {
              worktreeId: target.id,
              serviceName: service.name,
              checkedBy:
                service.healthCheck === null ? 'process' : service.healthCheck.type,
            });
            const result: ServiceResult = {
              name: service.name,
              status: 'ready',
              ready: true,
              port,
              portVariable: service.portVariable,
              urls,
              pid: child.pid,
              logFile,
              error: null,
              warnings: [],
            };
            return { ready: true, result };
          }

          // Failed readiness or bind conflict: clean up the process we started.
          const ownership = await checkProcessOwnership(record, this.inspector);
          if (ownership === 'owned') {
            await terminateProcessTree(
              { pid: record.pid, pgid: record.pgid },
              { graceMs: this.stopGraceMs },
            );
          }
          const exitCode = child.exitInfo()?.code ?? null;
          ctx.store.updateProcessStatus(target.id, service.name, 'failed', {
            exitCode,
            exitedAt: this.nowIso(),
          });
          record = null;
          spawned = null;

          if (readiness.reason === 'port-in-use' && port !== null && attempt < MAX_PORT_CONFLICT_ATTEMPTS) {
            await this.reallocatePortAfterConflict({
              ctx,
              target,
              service,
              definitions,
              portsByService,
              previousPort: port,
              attempt,
              config,
              logFileFor,
              ...(signal === undefined ? {} : { signal }),
            });
            continue;
          }

          lastError =
            readiness.reason === 'port-in-use'
              ? {
                  code: 'PORT_CONFLICT',
                  message: `Port ${port} remained in use after ${MAX_PORT_CONFLICT_ATTEMPTS} attempts.`,
                }
              : readiness.reason === 'timeout'
                ? { code: 'SERVICE_HEALTH_TIMEOUT', message: readiness.message ?? 'Readiness check timed out.' }
                : { code: 'SERVICE_START_FAILED', message: readiness.message ?? 'Service failed to start.' };
          this.events.emit('service:failed', {
            worktreeId: target.id,
            serviceName: service.name,
            code: lastError.code,
            message: lastError.message,
          });
          return { ready: false, result: this.failedResult(service, port, logFile, lastError) };
        } catch (error) {
          if (isWorktreeManagerError(error) && error.code === 'OPERATION_ABORTED') {
            if (record !== null) {
              const ownership = await checkProcessOwnership(record, this.inspector).catch(() => 'mismatch');
              if (ownership === 'owned') {
                await terminateProcessTree(
                  { pid: record.pid, pgid: record.pgid },
                  { graceMs: this.stopGraceMs },
                ).catch(() => undefined);
              }
              ctx.store.updateProcessStatus(target.id, service.name, 'failed', {
                exitedAt: this.nowIso(),
              });
            } else if (spawned !== null && spawned.isAlive()) {
              try {
                spawned.child.kill('SIGKILL');
              } catch {
                // Already gone.
              }
            }
            throw error;
          }
          if (record !== null) {
            const ownership = await checkProcessOwnership(record, this.inspector).catch(() => 'mismatch');
            if (ownership === 'owned') {
              await terminateProcessTree(
                { pid: record.pid, pgid: record.pgid },
                { graceMs: this.stopGraceMs },
              ).catch(() => undefined);
            }
            ctx.store.updateProcessStatus(target.id, service.name, 'failed', {
              exitedAt: this.nowIso(),
            });
          }
          const code = isWorktreeManagerError(error) ? error.code : 'SERVICE_START_FAILED';
          lastError = { code, message: errorMessage(error) };
          this.events.emit('service:failed', {
            worktreeId: target.id,
            serviceName: service.name,
            code,
            message: lastError.message,
          });
          return { ready: false, result: this.failedResult(service, port, logFile, lastError) };
        }
      }

      return { ready: false, result: this.failedResult(service, portsByService.get(service.name) ?? null, logFile, lastError) };
    } finally {
      // Nothing to do: child processes are intentionally detached on success.
    }
  }

  private async writeGeneratedEnvForTarget(
    ctx: RepoContext,
    target: Worktree,
    definitions: readonly StoredService[],
    portsByService: ReadonlyMap<string, number | null>,
    config: WorktreeManagerConfig,
  ): Promise<void> {
    const variables = buildGeneratedEnvVariables({
      worktreeId: target.id,
      worktreePath: target.path,
      branch: target.branch,
      services: definitions.map((service) => ({
        name: service.name,
        portVariable: service.portVariable,
        port: portsByService.get(service.name) ?? null,
      })),
    });
    await writeGeneratedEnvFile({
      worktreePath: target.path,
      commonDir: ctx.commonDir,
      generatedEnvFile: config.environment.generatedEnvFile,
      variables,
      now: this.now,
    });
  }

  private async reallocatePortAfterConflict(params: {
    ctx: RepoContext;
    target: Worktree;
    service: StoredService;
    definitions: readonly StoredService[];
    portsByService: Map<string, number | null>;
    previousPort: number;
    attempt: number;
    config: WorktreeManagerConfig;
    logFileFor: (serviceName: string) => string;
    signal?: AbortSignal;
  }): Promise<void> {
    const { ctx, target, service, definitions, portsByService, previousPort, attempt, config, signal } = params;
    let newPort: number | null = null;
    await ctx.locks.withLock(
      'state',
      async () => {
        throwIfAborted(signal);
        ctx.store.deletePortAllocation(target.id, service.name);
        this.events.emit('port:released', {
          worktreeId: target.id,
          serviceName: service.name,
          port: previousPort,
        });
        const allocations = await synchronizePorts({
          store: ctx.store,
          worktreeId: target.id,
          ranges: config.ports.ranges,
          services: definitions.map((definition) => ({
            serviceName: definition.name,
            rangeKey: definition.rangeKey,
          })),
          excludePorts: new Map([[service.name, previousPort]]),
          isBindable: this.bindCheck,
          now: this.now,
          ...(signal === undefined ? {} : { signal }),
          onAllocated: (allocation) => this.events.emit('port:allocated', allocation),
          onReleased: (allocation) =>
            this.events.emit('port:released', {
              worktreeId: target.id,
              serviceName: allocation.serviceName,
              port: allocation.port,
            }),
        });
        for (const allocation of allocations) {
          portsByService.set(allocation.serviceName, allocation.port);
        }
        newPort = portsByService.get(service.name) ?? null;
      },
      { signal },
    );

    const assigned = newPort ?? previousPort;
    this.events.emit('port:reassigned', {
      worktreeId: target.id,
      serviceName: service.name,
      previousPort,
      newPort: assigned,
      attempt,
    });
    await this.writeGeneratedEnvForTarget(ctx, target, definitions, portsByService, config);
  }

  async stopServices(
    worktreePath: string,
    serviceNames?: string[],
    options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    const signal = options.signal;
    throwIfAborted(signal);
    const { ctx, canonicalStart } = await this.openContext(worktreePath);
    try {
      const worktreeId = worktreeIdForPath(canonicalStart);
      await ctx.locks.withLock(
        `worktree-${worktreeId}`,
        () => this.stopServicesLocked(ctx, canonicalStart, serviceNames, signal),
        { signal },
      );
    } finally {
      ctx.close();
    }
  }

  private async stopServicesLocked(
    ctx: RepoContext,
    canonicalStart: string,
    serviceNames: string[] | undefined,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const registered = await listRegisteredWorktrees(canonicalStart);
    const target = this.findRegisteredWorktree(registered, canonicalStart);
    const services = ctx.store.listServices(target.id);
    if (services.length === 0) {
      if (serviceNames !== undefined && serviceNames.length > 0) {
        const unknown = serviceNames[0];
        throw new WorktreeManagerError('SERVICE_NOT_FOUND', `Unknown service: "${unknown}".`, {
          details: { service: unknown ?? null },
        });
      }
      return;
    }

    const order = expandWithDependents(services, serviceNames);
    let firstError: WorktreeManagerError | null = null;

    for (const name of order) {
      throwIfAborted(signal);
      const record = ctx.store.getProcess(target.id, name);
      if (record === null) {
        continue;
      }
      if (record.status === 'stopped' || record.status === 'failed' || record.status === 'unknown') {
        continue;
      }
      const ownership = await checkProcessOwnership(record, this.inspector);
      if (ownership === 'dead') {
        ctx.store.updateProcessStatus(target.id, name, 'stopped', {
          exitedAt: this.nowIso(),
        });
        continue;
      }
      if (ownership === 'mismatch') {
        ctx.store.deleteProcess(target.id, name);
        firstError ??= new WorktreeManagerError(
          'PROCESS_OWNERSHIP_MISMATCH',
          `PID ${record.pid} for service "${name}" belongs to another process (start token changed). The stale record was cleared and the process was not signalled.`,
          { details: { pid: record.pid, service: name } },
        );
        continue;
      }

      ctx.store.updateProcessStatus(target.id, name, 'stopping');
      try {
        await terminateProcessTree(
          { pid: record.pid, pgid: record.pgid },
          { graceMs: this.stopGraceMs },
        );
      } catch (error) {
        const message = errorMessage(error);
        ctx.store.updateProcessStatus(target.id, name, 'failed', { exitedAt: this.nowIso() });
        firstError ??=
          isWorktreeManagerError(error)
            ? error
            : new WorktreeManagerError('PROCESS_STOP_FAILED', `Could not stop service "${name}": ${message}`, {
                cause: error,
              });
        continue;
      }
      ctx.store.updateProcessStatus(target.id, name, 'stopped', { exitedAt: this.nowIso() });
      this.events.emit('service:stopped', {
        worktreeId: target.id,
        serviceName: name,
        pid: record.pid,
        exitCode: record.exitCode,
      });
    }

    if (firstError !== null) {
      throw firstError;
    }
  }

  async restartServices(
    worktreePath: string,
    serviceNames?: string[],
    options: { signal?: AbortSignal } = {},
  ): Promise<ServiceResult[]> {
    throwIfAborted(options.signal);
    let expanded: string[] | undefined;
    if (serviceNames !== undefined && serviceNames.length > 0) {
      const { ctx, canonicalStart } = await this.openContext(worktreePath);
      try {
        const registered = await listRegisteredWorktrees(canonicalStart);
        const target = this.findRegisteredWorktree(registered, canonicalStart);
        const services = ctx.store.listServices(target.id);
        expanded = expandWithNeighborhood(services, serviceNames);
      } finally {
        ctx.close();
      }
    }
    await this.stopServices(worktreePath, expanded, options);
    return this.startServices(worktreePath, expanded, options);
  }

  // ------------------------------------------------------------------ status

  private async reconcileProcesses(
    ctx: RepoContext,
    worktreeId: string,
    signal: AbortSignal | undefined,
  ): Promise<Set<string>> {
    const stale = new Set<string>();
    for (const record of ctx.store.listProcesses(worktreeId)) {
      throwIfAborted(signal);
      if (record.status !== 'running' && record.status !== 'starting' && record.status !== 'stopping') {
        continue;
      }
      const ownership = await checkProcessOwnership(record, this.inspector);
      if (ownership === 'owned') {
        continue;
      }
      stale.add(record.serviceName);
      if (ownership === 'dead') {
        const status: ServiceRuntimeStatus = record.status === 'stopping' ? 'stopped' : 'failed';
        ctx.store.updateProcessStatus(worktreeId, record.serviceName, status, {
          exitedAt: this.nowIso(),
        });
        this.events.emit('service:exited', {
          worktreeId,
          serviceName: record.serviceName,
          pid: record.pid,
          exitCode: record.exitCode,
          signal: null,
        });
      } else {
        ctx.store.deleteProcess(worktreeId, record.serviceName);
      }
    }
    return stale;
  }

  async getStatus(
    worktreePath: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<WorktreeEnvironmentStatus> {
    throwIfAborted(options.signal);
    const { ctx, canonicalStart } = await this.openContext(worktreePath);
    try {
      const registered = await listRegisteredWorktrees(canonicalStart);
      const target = this.findRegisteredWorktree(registered, canonicalStart);
      for (const worktree of registered.worktrees) {
        ctx.store.upsertWorktree(worktree);
      }
      const row = ctx.store.getWorktreeByPath(target.path);
      if (row === null) {
        throw new WorktreeManagerError('STATE_ERROR', `Worktree state is missing for ${target.path}.`);
      }
      const staleProcesses = await this.reconcileProcesses(ctx, target.id, options.signal);
      const allocations = ctx.store.listPortAllocations(target.id);
      const definitions = this.withPorts(ctx.store.listServices(target.id), allocations);
      const records = new Map(
        ctx.store.listProcesses(target.id).map((record) => [record.serviceName, record]),
      );

      const services: ServiceStatus[] = [];
      for (const service of definitions) {
        throwIfAborted(options.signal);
        const record = records.get(service.name) ?? null;
        const runtime: ServiceRuntimeStatus = record?.status ?? 'stopped';
        const logFile = record?.logFile ?? serviceLogFile(ctx.logsDir, target.id, service.name);
        let health: ServiceStatus['health'] = 'unknown';
        if (runtime === 'running') {
          health = await quickHealthCheck({
            healthCheck: service.healthCheck,
            port: service.port,
            logFollower: new LogFollower(logFile),
            timeoutMs: 1000,
          });
        }
        let lastError: string | null = null;
        if (runtime === 'failed') {
          const tail = stripAnsi(
            await readLogTail(logFile, { tail: 3, maxBytes: 4096 }).catch(() => ''),
          ).trim();
          const exitNote =
            record?.exitCode !== null && record?.exitCode !== undefined
              ? `Exited with code ${record.exitCode}`
              : 'Service failed';
          lastError = tail.length > 0 ? `${exitNote}: ${tail.split(/\r?\n/).slice(-2).join(' | ')}` : exitNote;
        }
        const running = runtime === 'running';
        services.push({
          name: service.name,
          ...(service.group === undefined ? {} : { group: service.group }),
          directory: service.directory,
          command: service.command,
          dependsOn: service.dependsOn,
          runtime,
          health,
          healthy: running && (health === 'healthy' || health === 'not-applicable'),
          pid: running || runtime === 'starting' ? (record?.pid ?? null) : null,
          port: service.port,
          portVariable: service.portVariable,
          rangeKey: service.rangeKey,
          urls: urlsForPort(service.port),
          logFile,
          startedAt: record?.startedAt ?? null,
          exitCode: record?.exitCode ?? null,
          lastError,
          stalePidReconciled: staleProcesses.has(service.name),
        });
      }

      const worktreeState = rowToWorktree(row);
      worktreeState.isPrunable = target.isPrunable;

      return {
        worktree: worktreeState,
        preparation: {
          status: row.preparation_status,
          preparedAt: row.prepared_at,
          packageManager: row.package_manager,
          dependencyStrategy: row.dependency_strategy,
          dependencyRationale: row.dependency_rationale,
          dependencyFingerprint: row.dependency_fingerprint,
          lastError: row.last_error,
        },
        services,
        ports: allocations,
        stale: target.isPrunable,
        reconciledAt: this.nowIso(),
      };
    } finally {
      ctx.close();
    }
  }

  async getPorts(
    worktreePath: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<PortAllocation[]> {
    throwIfAborted(options.signal);
    const { ctx, canonicalStart } = await this.openContext(worktreePath);
    try {
      const registered = await listRegisteredWorktrees(canonicalStart);
      const target = this.findRegisteredWorktree(registered, canonicalStart);
      const row = ctx.store.getWorktreeByPath(target.path);
      if (row === null) {
        return [];
      }
      return ctx.store.listPortAllocations(target.id);
    } finally {
      ctx.close();
    }
  }

  async getServiceLogs(
    worktreePath: string,
    serviceName: string,
    options: LogOptions = {},
  ): Promise<string> {
    throwIfAborted(options.signal);
    const { ctx, canonicalStart } = await this.openContext(worktreePath);
    try {
      const registered = await listRegisteredWorktrees(canonicalStart);
      const target = this.findRegisteredWorktree(registered, canonicalStart);
      const services = ctx.store.listServices(target.id);
      if (!services.some((service) => service.name === serviceName)) {
        throw new WorktreeManagerError('SERVICE_NOT_FOUND', `Unknown service: "${serviceName}".`, {
          details: { service: serviceName },
        });
      }
      const logFile = serviceLogFile(ctx.logsDir, target.id, serviceName);
      return await readLogTail(logFile, {
        ...(options.tail === undefined ? {} : { tail: options.tail }),
        ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
      });
    } finally {
      ctx.close();
    }
  }

  // ----------------------------------------------------------------- cleanup

  async cleanStaleWorktrees(
    repoPath?: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<CleanupResult> {
    throwIfAborted(options.signal);
    const startPath = repoPath ?? process.cwd();
    const { ctx, canonicalStart } = await this.openContext(startPath);
    try {
      const registered = await listRegisteredWorktrees(canonicalStart);
      const registeredPaths = new Set(registered.worktrees.map((worktree) => worktree.path));

      const removed: RemovedWorktree[] = [];
      const stoppedProcesses: StoppedProcess[] = [];
      const releasedPorts: number[] = [];
      const errors: CleanupError[] = [];

      const rows = ctx.store.listWorktrees();
      for (const row of rows) {
        throwIfAborted(options.signal);
        const directoryMissing = !(await pathExists(row.canonical_path));
        if (registeredPaths.has(row.canonical_path) && !directoryMissing) {
          continue;
        }
        if (registeredPaths.has(row.canonical_path) && directoryMissing) {
          ctx.store.setPreparationStatus(row.id, 'stale');
        } else if (row.preparation_status !== 'stale') {
          ctx.store.setPreparationStatus(row.id, 'stale');
          this.events.emit('worktree:stale', {
            worktreeId: row.id,
            path: row.canonical_path,
            reason: 'not-registered',
          });
        }

        await ctx.locks.withLock(
          `worktree-${row.id}`,
          async () => {
            const ports = ctx.store.listPortAllocations(row.id).map((allocation) => allocation.port);
            const processes = ctx.store.listProcesses(row.id);
            const stoppedServices: string[] = [];
            let stopFailed = false;

            for (const record of processes) {
              if (record.status !== 'running' && record.status !== 'starting' && record.status !== 'stopping') {
                continue;
              }
              const ownership = await checkProcessOwnership(record, this.inspector);
              if (ownership === 'owned') {
                ctx.store.updateProcessStatus(row.id, record.serviceName, 'stopping');
                try {
                  await terminateProcessTree(
                    { pid: record.pid, pgid: record.pgid },
                    { graceMs: this.stopGraceMs },
                  );
                } catch (error) {
                  stopFailed = true;
                  errors.push({
                    worktreeId: row.id,
                    path: row.canonical_path,
                    code: isWorktreeManagerError(error) ? error.code : 'CLEANUP_FAILED',
                    message: errorMessage(error),
                  });
                  continue;
                }
                ctx.store.updateProcessStatus(row.id, record.serviceName, 'stopped', {
                  exitedAt: this.nowIso(),
                });
                stoppedServices.push(record.serviceName);
                stoppedProcesses.push({
                  worktreeId: row.id,
                  serviceName: record.serviceName,
                  pid: record.pid,
                });
              } else if (ownership === 'mismatch') {
                // PID was reused by an unrelated process: never signal it, clear the record.
                ctx.store.deleteProcess(row.id, record.serviceName);
                errors.push({
                  worktreeId: row.id,
                  path: row.canonical_path,
                  code: 'PROCESS_OWNERSHIP_MISMATCH',
                  message: `PID ${record.pid} for service "${record.serviceName}" belongs to another process; it was not signalled.`,
                });
              }
            }

            if (stopFailed) {
              return;
            }

            ctx.store.deleteWorktree(row.id);
            for (const port of ports) {
              releasedPorts.push(port);
            }
            await this.removeLogDirectoryWithRetry(path.join(ctx.logsDir, row.id));
            removed.push({
              worktreeId: row.id,
              path: row.canonical_path,
              stoppedServices,
              releasedPorts: ports,
            });
            this.events.emit('worktree:cleaned', {
              worktreeId: row.id,
              path: row.canonical_path,
              stoppedServices,
              releasedPorts: ports,
            });
          },
          { signal: options.signal },
        );
      }

      return { removed, stoppedProcesses, releasedPorts, errors };
    } finally {
      ctx.close();
    }
  }

  private async removeLogDirectoryWithRetry(logDir: string): Promise<void> {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await fs.rm(logDir, { recursive: true, force: true });
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (attempt === 3 || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'ENOTEMPTY')) {
          this.logger.warn('Could not remove worktree log directory', {
            logDir,
            error: errorMessage(error),
          });
          return;
        }
        await delay(100);
      }
    }
  }
}

export function createWorktreeEnvironmentEngine(options?: EngineOptions): WorktreeEnvironmentEngine {
  return new CoreEngine(options);
}
