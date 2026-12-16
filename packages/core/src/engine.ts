import type { OperationOptions } from './common.js';
import type { EngineEventBus } from './events/types.js';
import type { Logger } from './logging/types.js';
import type { PortAllocation } from './ports/types.js';
import type { LogOptions } from './processes/types.js';
import type {
  CleanupResult,
  PrepareAndStartOptions,
  PrepareAndStartResult,
  PrepareOptions,
  PreparationResult,
  ServiceResult,
  Worktree,
  WorktreeEnvironmentStatus,
} from './worktree/types.js';

export interface LockOptions {
  /** A lock older than this is treated as stale. Default 30000 ms. */
  staleMs?: number;
  /** Number of retries while another process holds a lock. Default 100. */
  retries?: number;
  /** Minimum wait between retries. Default 50 ms. */
  retryDelayMs?: number;
  /** Maximum wait between retries. Default 1000 ms. */
  retryMaxDelayMs?: number;
}

/**
 * Options for embedding the Core Engine. All interfaces (CLI, MCP, VS Code)
 * create an engine with these options and share state only through
 * <git-common-dir>/worktree-manager/.
 */
export interface EngineOptions {
  logger?: Logger;
  events?: EngineEventBus;
  /** Injectable clock for deterministic tests. Default Date.now. */
  clock?: () => Date;
  lock?: LockOptions;
  /** Grace period before SIGKILL/taskkill /F when stopping a service. Default 5000 ms. */
  stopGraceMs?: number;
}

/**
 * Public Core Engine contract. All three clients delegate to this interface.
 * Every method is idempotent, cancellation-aware, and safe under concurrent
 * calls from multiple processes.
 */
export interface WorktreeEnvironmentEngine {
  /**
   * Lists worktrees from `git worktree list --porcelain` and reconciles them
   * with the shared state store. `repoPath` defaults to process.cwd() and may
   * point to any directory inside the repository, including a worktree.
   */
  discoverWorktrees(repoPath?: string, options?: OperationOptions): Promise<Worktree[]>;

  /**
   * Prepares dependencies, env files, ports, and service definitions for one
   * worktree. Re-running on a ready worktree is a no-op unless `force` is set.
   * Throws WorktreeManagerError on failure.
   */
  prepareWorktree(worktreePath: string, options?: PrepareOptions): Promise<PreparationResult>;

  /**
   * Runs prepareWorktree, then starts services in dependency order. One
   * failing service does not hide healthy services; dependents of a failed
   * service are reported as blocked.
   */
  prepareAndStart(
    worktreePath: string,
    options?: PrepareAndStartOptions,
  ): Promise<PrepareAndStartResult>;

  /**
   * Starts services in dependency order and waits for readiness probes.
   * When `serviceNames` is given, transitive dependencies are started too.
   * Already running services are skipped and reported as already-running.
   */
  startServices(
    worktreePath: string,
    serviceNames?: string[],
    options?: OperationOptions,
  ): Promise<ServiceResult[]>;

  /**
   * Stops services in reverse dependency order. When `serviceNames` is given,
   * running dependents of those services are stopped first. Resolves when all
   * selected process trees have exited.
   */
  stopServices(
    worktreePath: string,
    serviceNames?: string[],
    options?: OperationOptions,
  ): Promise<void>;

  /**
   * Stops and then starts the selected services. Running dependents of a
   * selected service are stopped during the stop step and started again after
   * the selected services are ready. Omit `serviceNames` to restart all.
   */
  restartServices(
    worktreePath: string,
    serviceNames?: string[],
    options?: OperationOptions,
  ): Promise<ServiceResult[]>;

  /** Returns the current environment state after reconciling stale PIDs. */
  getStatus(worktreePath: string, options?: OperationOptions): Promise<WorktreeEnvironmentStatus>;

  /** Returns persisted port reservations for the worktree. */
  getPorts(worktreePath: string, options?: OperationOptions): Promise<PortAllocation[]>;

  /**
   * Reads a service log from <git-common-dir>/worktree-manager/logs/<id>/<service>.log.
   * Returns at most `maxBytes` from the end, then at most `tail` lines.
   */
  getServiceLogs(
    worktreePath: string,
    serviceName: string,
    options?: LogOptions,
  ): Promise<string>;

  /**
   * Finds worktrees that Git no longer lists, stops their managed processes,
   * releases their ports, and removes their state. Managed services are stopped
   * before state cleanup so Windows file handles do not block directory removal.
   */
  cleanStaleWorktrees(repoPath?: string, options?: OperationOptions): Promise<CleanupResult>;
}
