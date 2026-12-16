import type { EngineErrorDetails } from '@worktree-manager/core';
import { isWorktreeManagerError } from '@worktree-manager/core';
import { EXIT_CODES, exitCodeForErrorCode } from './exit-codes.js';

export const CLI_USAGE_ERROR_CODE = 'USAGE_ERROR';
export const CLI_UNEXPECTED_ERROR_CODE = 'UNEXPECTED_ERROR';

export interface CliErrorDocument {
  code: string;
  message: string;
  details?: EngineErrorDetails;
}

export interface BulkEntry<T> {
  path: string;
  ok: boolean;
  data?: T;
  error?: CliErrorDocument;
}

export interface JsonSuccessEnvelope {
  ok: true;
  command: string;
  data: unknown;
}

/**
 * Failure envelope. `error` is present when the command stopped with an
 * error; `data` is present for partial failures (failed services or --all
 * entries), where the result itself holds the per-item errors.
 */
export interface JsonFailureEnvelope {
  ok: false;
  command: string;
  data?: unknown;
  error?: CliErrorDocument;
}

export type JsonEnvelope = JsonSuccessEnvelope | JsonFailureEnvelope;

export function writeJsonEnvelope(envelope: JsonEnvelope): void {
  process.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
}

export function writeResultEnvelope(command: string, ok: boolean, data: unknown): void {
  writeJsonEnvelope(ok ? { ok: true, command, data } : { ok: false, command, data });
}

export interface ConvertedError {
  document: CliErrorDocument;
  exitCode: number;
}

export function toCliError(error: unknown): ConvertedError {
  if (isWorktreeManagerError(error)) {
    const document: CliErrorDocument =
      error.details === undefined
        ? { code: error.code, message: error.message }
        : { code: error.code, message: error.message, details: error.details };
    return { document, exitCode: exitCodeForErrorCode(error.code) };
  }
  const message = error instanceof Error ? error.message : String(error);
  return {
    document: { code: CLI_UNEXPECTED_ERROR_CODE, message },
    exitCode: EXIT_CODES.unexpected,
  };
}
