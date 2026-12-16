import type { OperationOptions } from '../common.js';
import type { WorktreeId } from '../worktree/types.js';

export type ServiceRuntimeStatus =
  | 'starting'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'failed'
  | 'unknown';

export type ServiceHealth = 'healthy' | 'unhealthy' | 'unknown' | 'not-applicable';

/**
 * Persisted ownership record for a detached service process. The engine checks
 * these fields before it sends a signal to a PID.
 */
export interface ManagedProcessRecord {
  worktreeId: WorktreeId;
  serviceName: string;
  pid: number;
  /** POSIX process group id. Null on Windows or when not applicable. */
  pgid: number | null;
  /**
   * OS-specific process start identity used to detect PID reuse:
   * Linux boot id + /proc/<pid>/stat starttime, macOS ps lstart,
   * Windows process creation date from CIM.
   */
  startToken: string;
  /** SHA-256 of the resolved argv and working directory (no env values). */
  commandSignature: string;
  /** Resolved command template with non-secret metadata, for diagnostics. */
  command: string;
  directory: string;
  port: number | null;
  logFile: string;
  status: ServiceRuntimeStatus;
  exitCode: number | null;
  startedAt: string;
  exitedAt: string | null;
}

export interface LogOptions extends OperationOptions {
  /** Number of trailing lines to return. Default 200. */
  tail?: number;
  /** Maximum number of bytes to read from the end of the log. Default 262144. */
  maxBytes?: number;
}
