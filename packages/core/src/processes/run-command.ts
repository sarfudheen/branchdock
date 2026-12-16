import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { spawn } from 'cross-spawn';
import { WorktreeManagerError } from '../errors.js';

const execFileAsync = promisify(execFile);
const MAX_OUTPUT_CHARS = 64 * 1024;

export interface RunCommandOptions {
  command: string;
  args: readonly string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

export interface RunCommandResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  output: string;
}

/**
 * Runs a non-detached command without a shell and captures combined output.
 * Used for package manager installs. Output is kept only in memory.
 */
export function runCommand(options: RunCommandOptions): Promise<RunCommandResult> {
  if (options.signal?.aborted) {
    return Promise.reject(new WorktreeManagerError('OPERATION_ABORTED', 'The operation was aborted.'));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });

    let output = '';
    const append = (chunk: Buffer): void => {
      output += chunk.toString('utf8');
      if (output.length > MAX_OUTPUT_CHARS) {
        output = output.slice(output.length - MAX_OUTPUT_CHARS);
      }
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      options.signal?.removeEventListener('abort', onAbort);
      fn();
    };

    const onAbort = (): void => {
      const pid = child.pid;
      if (pid !== undefined) {
        if (process.platform === 'win32') {
          void execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }).catch(() => undefined);
        } else {
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {
            try {
              child.kill('SIGKILL');
            } catch {
              // Process already exited.
            }
          }
        }
      }
      finish(() => reject(new WorktreeManagerError('OPERATION_ABORTED', 'The operation was aborted.')));
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (error: Error) => {
      finish(() => reject(error));
    });
    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      finish(() => resolve({ exitCode: code, signal, output }));
    });
  });
}
