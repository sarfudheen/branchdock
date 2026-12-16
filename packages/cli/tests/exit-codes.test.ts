import { describe, expect, it } from 'vitest';
import { ENGINE_ERROR_CODES } from '../../core/src/errors.js';
import {
  ENGINE_ERROR_EXIT_CODES,
  EXIT_CODES,
  exitCodeForErrorCode,
} from '../src/exit-codes.js';

describe('CLI exit codes', () => {
  it('uses documented stable values', () => {
    expect(EXIT_CODES).toEqual({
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
    });
  });

  it('maps every engine error code to its documented exit code', () => {
    const expected: Record<string, number> = {
      INVALID_PATH: 3,
      NOT_A_GIT_REPOSITORY: 3,
      GIT_COMMAND_FAILED: 3,
      WORKTREE_NOT_FOUND: 3,
      WORKTREE_NOT_REGISTERED: 3,
      WORKTREE_NOT_PREPARED: 3,
      REFERENCE_WORKTREE_NOT_FOUND: 3,
      CONFIG_INVALID: 4,
      ENV_GENERATED_FILE_TRACKED: 4,
      DEPENDENCY_CONFLICT: 5,
      DEPENDENCY_INSTALL_FAILED: 5,
      PACKAGE_MANAGER_UNSUPPORTED: 5,
      PORT_RANGE_EXHAUSTED: 6,
      PORT_CONFLICT: 6,
      SERVICE_NOT_FOUND: 7,
      SERVICE_LIMIT_EXCEEDED: 7,
      SERVICE_START_FAILED: 7,
      SERVICE_DEPENDENCY_FAILED: 7,
      SERVICE_HEALTH_TIMEOUT: 7,
      PROCESS_OWNERSHIP_MISMATCH: 8,
      PROCESS_STOP_FAILED: 8,
      LOCK_TIMEOUT: 9,
      STATE_ERROR: 9,
      STATE_DRIVER_UNAVAILABLE: 9,
      CLEANUP_FAILED: 9,
      OPERATION_ABORTED: 130,
    };

    expect(Object.keys(ENGINE_ERROR_EXIT_CODES).sort()).toEqual([...ENGINE_ERROR_CODES].sort());
    expect(ENGINE_ERROR_EXIT_CODES).toEqual(expected);
    for (const code of ENGINE_ERROR_CODES) {
      expect(exitCodeForErrorCode(code)).toBe(expected[code]);
    }
  });

  it('maps unknown codes to the unexpected-error exit code', () => {
    expect(exitCodeForErrorCode('SOMETHING_NEW')).toBe(1);
  });
});
