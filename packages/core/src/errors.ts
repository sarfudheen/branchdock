export const ENGINE_ERROR_CODES = [
  'INVALID_PATH',
  'NOT_A_GIT_REPOSITORY',
  'GIT_COMMAND_FAILED',
  'WORKTREE_NOT_FOUND',
  'WORKTREE_NOT_REGISTERED',
  'WORKTREE_NOT_PREPARED',
  'REFERENCE_WORKTREE_NOT_FOUND',
  'CONFIG_INVALID',
  'ENV_GENERATED_FILE_TRACKED',
  'DEPENDENCY_CONFLICT',
  'DEPENDENCY_INSTALL_FAILED',
  'PACKAGE_MANAGER_UNSUPPORTED',
  'PORT_RANGE_EXHAUSTED',
  'PORT_CONFLICT',
  'SERVICE_NOT_FOUND',
  'SERVICE_LIMIT_EXCEEDED',
  'SERVICE_START_FAILED',
  'SERVICE_DEPENDENCY_FAILED',
  'SERVICE_HEALTH_TIMEOUT',
  'PROCESS_OWNERSHIP_MISMATCH',
  'PROCESS_STOP_FAILED',
  'LOCK_TIMEOUT',
  'STATE_ERROR',
  'STATE_DRIVER_UNAVAILABLE',
  'OPERATION_ABORTED',
  'CLEANUP_FAILED',
] as const;

export type EngineErrorCode = (typeof ENGINE_ERROR_CODES)[number];

/**
 * Small, JSON-safe context for an error. Values must never contain secrets,
 * environment file contents, or raw service environment variables.
 */
export type EngineErrorDetails = Readonly<Record<string, string | number | boolean | null>>;

export interface WorktreeManagerErrorOptions {
  cause?: unknown;
  details?: EngineErrorDetails;
}

/**
 * The only error type thrown by the Core Engine for expected failures.
 * CLI and MCP adapters map `code` to exit codes and tool errors.
 */
export class WorktreeManagerError extends Error {
  readonly code: EngineErrorCode;
  readonly details: EngineErrorDetails | undefined;

  constructor(code: EngineErrorCode, message: string, options: WorktreeManagerErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'WorktreeManagerError';
    this.code = code;
    this.details = options.details;
  }

  toJSON(): {
    name: string;
    code: EngineErrorCode;
    message: string;
    details?: EngineErrorDetails;
  } {
    if (this.details === undefined) {
      return { name: this.name, code: this.code, message: this.message };
    }
    return { name: this.name, code: this.code, message: this.message, details: this.details };
  }
}

export function isWorktreeManagerError(error: unknown): error is WorktreeManagerError {
  if (error instanceof WorktreeManagerError) {
    return true;
  }
  if (!(error instanceof Error) || error.name !== 'WorktreeManagerError') {
    return false;
  }
  const code = (error as Partial<WorktreeManagerError>).code;
  return typeof code === 'string' && (ENGINE_ERROR_CODES as readonly string[]).includes(code);
}

export interface ServiceError {
  code: EngineErrorCode;
  message: string;
}
