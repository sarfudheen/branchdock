import { closeSync, openSync } from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import { spawn } from 'cross-spawn';
import { WorktreeManagerError } from '../errors.js';
import { errorMessage } from '../util/async.js';
import { isPidAlive } from './ownership.js';
import { prepareLogFile } from './logs.js';

export interface SpawnDetachedParams {
  /** Resolved argv: [executable, ...args]. */
  argv: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  logFile: string;
}

export interface SpawnDetachedResult {
  pid: number;
  pgid: number | null;
  child: ChildProcess;
  isAlive(): boolean;
  exitInfo(): { code: number | null; signal: string | null } | null;
}

/**
 * Spawns a detached background service with stdout and stderr redirected to
 * the service log file. The child keeps running after the caller exits.
 * No shell is used; cross-spawn handles Windows .cmd shims.
 */
export async function spawnDetachedService(
  params: SpawnDetachedParams,
): Promise<SpawnDetachedResult> {
  const [command, ...args] = params.argv;
  if (command === undefined || command.length === 0) {
    throw new WorktreeManagerError('SERVICE_START_FAILED', 'Service command is empty.');
  }

  await prepareLogFile(params.logFile);

  const stdoutFd = openSync(params.logFile, 'a', 0o600);
  const stderrFd = openSync(params.logFile, 'a', 0o600);

  let child: ChildProcess;
  try {
    child = spawn(command, args, {
      cwd: params.cwd,
      env: params.env,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', stdoutFd, stderrFd],
    });
  } catch (error) {
    closeSync(stdoutFd);
    closeSync(stderrFd);
    throw new WorktreeManagerError(
      'SERVICE_START_FAILED',
      `Could not start service command "${command}": ${errorMessage(error)}`,
      { cause: error },
    );
  }

  const spawnResult = await new Promise<{ pid: number }>((resolve, reject) => {
    const onSpawn = (): void => {
      child.removeListener('error', onError);
      if (child.pid === undefined) {
        reject(new WorktreeManagerError('SERVICE_START_FAILED', `Service command "${command}" has no PID.`));
        return;
      }
      resolve({ pid: child.pid });
    };
    const onError = (error: Error): void => {
      child.removeListener('spawn', onSpawn);
      reject(
        new WorktreeManagerError(
          'SERVICE_START_FAILED',
          `Could not start service command "${command}": ${errorMessage(error)}`,
          { cause: error },
        ),
      );
    };
    child.once('spawn', onSpawn);
    child.once('error', onError);
  }).catch((error) => {
    closeSync(stdoutFd);
    closeSync(stderrFd);
    throw error;
  });

  // The child inherited duplicates of the descriptors; close the parent copies.
  try {
    closeSync(stdoutFd);
  } catch {
    // Ignore close errors.
  }
  try {
    closeSync(stderrFd);
  } catch {
    // Ignore close errors.
  }

  let exit: { code: number | null; signal: string | null } | null = null;
  child.once('exit', (code, signal) => {
    exit = { code, signal };
  });
  child.on('error', () => {
    // Errors after spawn (for example failed kill) must not crash the process.
  });
  child.unref();

  const pid = spawnResult.pid;
  return {
    pid,
    pgid: process.platform === 'win32' ? null : pid,
    child,
    isAlive(): boolean {
      return exit === null && isPidAlive(pid);
    },
    exitInfo(): { code: number | null; signal: string | null } | null {
      return exit;
    },
  };
}
