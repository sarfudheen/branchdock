import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { WorktreeManagerError } from '../errors.js';
import { delay } from '../util/async.js';
import { isPidAlive } from './ownership.js';

const execFileAsync = promisify(execFile);

export interface TerminateTarget {
  pid: number;
  pgid: number | null;
}

export interface TerminateOptions {
  /** Time between SIGTERM/taskkill and SIGKILL/taskkill /F. Default 5000 ms. */
  graceMs?: number;
  /** Time to wait after SIGKILL/taskkill /F. Default 2000 ms. */
  forceWaitMs?: number;
  pollIntervalMs?: number;
}

function isGroupAlive(pgid: number): boolean {
  if (pgid <= 0) {
    return false;
  }
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function isTargetAlive(target: TerminateTarget): boolean {
  if (isPidAlive(target.pid)) {
    return true;
  }
  return process.platform !== 'win32' && target.pgid !== null && isGroupAlive(target.pgid);
}

function signalPosix(target: TerminateTarget, signal: NodeJS.Signals): void {
  try {
    if (target.pgid !== null && target.pgid > 0) {
      process.kill(-target.pgid, signal);
    } else {
      process.kill(target.pid, signal);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') {
      return;
    }
    try {
      process.kill(target.pid, signal);
    } catch {
      // Process already exited.
    }
  }
}

async function taskkill(pid: number, force: boolean): Promise<boolean> {
  const args = ['/PID', String(pid), '/T'];
  if (force) {
    args.push('/F');
  }
  try {
    await execFileAsync('taskkill', args, { windowsHide: true });
    return true;
  } catch {
    // taskkill exits non-zero when the process is gone or rejects soft termination without /F.
    return false;
  }
}

async function waitForExit(
  target: TerminateTarget,
  timeoutMs: number,
  pollIntervalMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (!isTargetAlive(target)) {
      return true;
    }
    if (Date.now() >= deadline) {
      return false;
    }
    await delay(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())));
  }
}

/**
 * Stops a process tree. POSIX uses process-group SIGTERM then SIGKILL;
 * Windows uses taskkill /T then taskkill /T /F. The caller must verify
 * process ownership before calling this function.
 */
export async function terminateProcessTree(
  target: TerminateTarget,
  options: TerminateOptions = {},
): Promise<void> {
  const graceMs = options.graceMs ?? 5000;
  const forceWaitMs = options.forceWaitMs ?? 2000;
  const pollIntervalMs = options.pollIntervalMs ?? 100;

  if (!isTargetAlive(target)) {
    return;
  }

  let softDelivered = true;
  if (process.platform === 'win32') {
    softDelivered = await taskkill(target.pid, false);
  } else {
    signalPosix(target, 'SIGTERM');
  }

  if (softDelivered && (await waitForExit(target, graceMs, pollIntervalMs))) {
    return;
  }
  if (!isTargetAlive(target)) {
    return;
  }

  if (process.platform === 'win32') {
    await taskkill(target.pid, true);
  } else {
    signalPosix(target, 'SIGKILL');
  }

  if (await waitForExit(target, forceWaitMs, pollIntervalMs)) {
    return;
  }

  throw new WorktreeManagerError(
    'PROCESS_STOP_FAILED',
    `Process ${target.pid} did not exit after termination signals.`,
    { details: { pid: target.pid } },
  );
}
