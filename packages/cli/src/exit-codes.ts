import type { EngineErrorCode } from '@worktree-manager/core';

/**
 * Stable process exit codes for the CLI. Scripts can rely on these values.
 * Add new engine error codes to ENGINE_ERROR_EXIT_CODES; the Record type
 * makes a missing mapping a compile error.
 */
export const EXIT_CODES = {
  success: 0,
  unexpected: 1,
  usage: 2,
  environment: 3,
  configuration: 4,
  dependency: 5,
  port: 6,
  service: 7,
  process: 8,
  state: 9,
  aborted: 130,
} as const;

export type CliExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

export const ENGINE_ERROR_EXIT_CODES: Record<EngineErrorCode, CliExitCode> = {
  INVALID_PATH: EXIT_CODES.environment,
  NOT_A_GIT_REPOSITORY: EXIT_CODES.environment,
  GIT_COMMAND_FAILED: EXIT_CODES.environment,
  WORKTREE_NOT_FOUND: EXIT_CODES.environment,
  WORKTREE_NOT_REGISTERED: EXIT_CODES.environment,
  WORKTREE_NOT_PREPARED: EXIT_CODES.environment,
  REFERENCE_WORKTREE_NOT_FOUND: EXIT_CODES.environment,
  CONFIG_INVALID: EXIT_CODES.configuration,
  ENV_GENERATED_FILE_TRACKED: EXIT_CODES.configuration,
  DEPENDENCY_CONFLICT: EXIT_CODES.dependency,
  DEPENDENCY_INSTALL_FAILED: EXIT_CODES.dependency,
  PACKAGE_MANAGER_UNSUPPORTED: EXIT_CODES.dependency,
  PORT_RANGE_EXHAUSTED: EXIT_CODES.port,
  PORT_CONFLICT: EXIT_CODES.port,
  SERVICE_NOT_FOUND: EXIT_CODES.service,
  SERVICE_LIMIT_EXCEEDED: EXIT_CODES.service,
  SERVICE_START_FAILED: EXIT_CODES.service,
  SERVICE_DEPENDENCY_FAILED: EXIT_CODES.service,
  SERVICE_HEALTH_TIMEOUT: EXIT_CODES.service,
  PROCESS_OWNERSHIP_MISMATCH: EXIT_CODES.process,
  PROCESS_STOP_FAILED: EXIT_CODES.process,
  LOCK_TIMEOUT: EXIT_CODES.state,
  STATE_ERROR: EXIT_CODES.state,
  STATE_DRIVER_UNAVAILABLE: EXIT_CODES.state,
  CLEANUP_FAILED: EXIT_CODES.state,
  OPERATION_ABORTED: EXIT_CODES.aborted,
};

export function exitCodeForErrorCode(code: string): number {
  return ENGINE_ERROR_EXIT_CODES[code as EngineErrorCode] ?? EXIT_CODES.unexpected;
}
