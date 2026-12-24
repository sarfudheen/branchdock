import type { OperationOptions } from '../common.js';
import type { HealthCheckDefinition } from '../configuration/schema.js';
import type {
  DependencyPreparationResult,
  DependencyStrategy,
  PackageManager,
  ResolvedDependencyStrategy,
} from '../dependencies/types.js';
import type { EnvironmentPreparationResult } from '../environment/types.js';
import type { EngineErrorCode, ServiceError } from '../errors.js';
import type { PortAllocation } from '../ports/types.js';
import type { ServiceHealth, ServiceRuntimeStatus } from '../processes/types.js';

/**
 * Stable worktree identifier: `wt_` followed by 16 hex characters of
 * SHA-256 over the canonical worktree path.
 */
export type WorktreeId = string;

export interface Worktree {
  id: WorktreeId;
  /** Canonical absolute path (symlinks resolved). */
  path: string;
  /** Absolute path to the shared Git common directory. */
  commonDir: string;
  /** Short branch name without `refs/heads/`. Null when detached or bare. */
  branch: string | null;
  /** Commit SHA from `git worktree list --porcelain`, or null. */
  head: string | null;
  isMain: boolean;
  isBare: boolean;
  isDetached: boolean;
  /** True when Git reports the worktree as prunable (directory missing). */
  isPrunable: boolean;
  referenceWorktreeId: WorktreeId | null;
}

export type PreparationStatus = 'discovered' | 'preparing' | 'ready' | 'error' | 'stale';

/**
 * Resolved service definition as stored and shown to clients. Service `env`
 * values are intentionally excluded: they exist only in engine memory and the
 * service process environment.
 */
export interface PreparedService {
  name: string;
  group?: string;
  directory: string;
  command: string;
  rangeKey: string;
  portVariable: string;
  dependsOn: string[];
  healthCheck: HealthCheckDefinition | null;
  source: 'config' | 'package-json';
  port: number | null;
}

export interface PrepareOptions extends OperationOptions {
  /**
   * Replaces existing dependencies and re-runs dependency preparation. The
   * engine still does not overwrite env files unless environment.overwrite is
   * true in the configuration.
   */
  force?: boolean;
  /**
   * Adopts an existing non-recorded node_modules directory (recorded as
   * `pre-existing`) instead of throwing DEPENDENCY_CONFLICT. Ignored if
   * `force` is true.
   */
  adoptExistingDependencies?: boolean;
  /** Overrides dependencyStrategy from .branchdock.json. */
  dependencyStrategy?: DependencyStrategy;
  /** Overrides referenceWorktree from .branchdock.json. */
  referenceWorktreePath?: string;
}

export interface PrepareAndStartOptions extends PrepareOptions {
  /** Services to start. Dependencies are added automatically. Omit for all. */
  serviceNames?: string[];
}

export interface PreparationResult {
  worktree: Worktree;
  status: 'prepared' | 'already-prepared';
  configSource: 'file' | 'defaults';
  dependencies: DependencyPreparationResult;
  environment: EnvironmentPreparationResult;
  ports: PortAllocation[];
  services: PreparedService[];
  warnings: string[];
  durationMs: number;
}

export type ServiceResultStatus = 'ready' | 'already-running' | 'failed' | 'blocked';

export interface ServiceResult {
  name: string;
  /**
   * ready: started and ready in this call.
   * already-running: service was already running and passed readiness.
   * failed: start or readiness check failed.
   * blocked: a dependency failed, so this service was not started.
   */
  status: ServiceResultStatus;
  ready: boolean;
  port: number | null;
  portVariable: string;
  /** Local URLs for HTTP services, empty for other services. */
  urls: string[];
  pid: number | null;
  logFile: string;
  error: ServiceError | null;
  warnings: string[];
}

export interface PrepareAndStartResult {
  preparation: PreparationResult;
  services: ServiceResult[];
  /** True when every requested service is running and ready. */
  ready: boolean;
  failedServices: string[];
  blockedServices: string[];
  durationMs: number;
}

export interface ServiceStatus {
  name: string;
  group?: string;
  directory: string;
  command: string;
  dependsOn: string[];
  runtime: ServiceRuntimeStatus;
  health: ServiceHealth;
  healthy: boolean;
  pid: number | null;
  port: number | null;
  portVariable: string;
  rangeKey: string;
  urls: string[];
  logFile: string;
  startedAt: string | null;
  exitCode: number | null;
  lastError: string | null;
  /** True when startup reconciliation found and cleared a stale PID record. */
  stalePidReconciled: boolean;
}

export interface WorktreeEnvironmentStatus {
  worktree: Worktree;
  preparation: {
    status: PreparationStatus;
    preparedAt: string | null;
    packageManager: PackageManager | null;
    dependencyStrategy: ResolvedDependencyStrategy | null;
    dependencyRationale: string | null;
    dependencyFingerprint: string | null;
    lastError: string | null;
  };
  services: ServiceStatus[];
  ports: PortAllocation[];
  /** True when this worktree is no longer registered with Git. */
  stale: boolean;
  reconciledAt: string;
}

export interface RemovedWorktree {
  worktreeId: WorktreeId;
  path: string;
  stoppedServices: string[];
  releasedPorts: number[];
}

export interface StoppedProcess {
  worktreeId: WorktreeId;
  serviceName: string;
  pid: number;
}

export interface CleanupError {
  worktreeId: WorktreeId | null;
  path: string | null;
  code: EngineErrorCode;
  message: string;
}

export interface CleanupResult {
  removed: RemovedWorktree[];
  stoppedProcesses: StoppedProcess[];
  releasedPorts: number[];
  errors: CleanupError[];
}
