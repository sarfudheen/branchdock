import { promises as fs } from 'node:fs';
import path from 'node:path';
import { lock as acquireLock } from 'proper-lockfile';
import { WorktreeManagerError } from '../errors.js';
import { delay, throwIfAborted } from '../util/async.js';

export interface LockManagerOptions {
  staleMs?: number;
  retries?: number;
  retryDelayMs?: number;
  retryMaxDelayMs?: number;
}

export interface ResolvedLockManagerOptions {
  staleMs: number;
  retries: number;
  retryDelayMs: number;
  retryMaxDelayMs: number;
}

export function resolveLockOptions(options: LockManagerOptions = {}): ResolvedLockManagerOptions {
  return {
    staleMs: options.staleMs ?? 30_000,
    retries: options.retries ?? 100,
    retryDelayMs: options.retryDelayMs ?? 50,
    retryMaxDelayMs: options.retryMaxDelayMs ?? 1000,
  };
}

/**
 * Inter-process locks backed by proper-lockfile lock directories. Lock name
 * "state" maps to <locksDir>/state.lock, matching the documented layout.
 */
export class LockManager {
  constructor(
    private readonly locksDir: string,
    private readonly options: ResolvedLockManagerOptions,
  ) {}

  async withLock<T>(
    name: string,
    fn: () => Promise<T>,
    options: { signal?: AbortSignal } = {},
  ): Promise<T> {
    await fs.mkdir(this.locksDir, { recursive: true });
    const lockTarget = path.join(this.locksDir, name);
    let release: (() => Promise<void>) | null = null;
    let waitMs = this.options.retryDelayMs;

    for (let attempt = 0; ; attempt += 1) {
      throwIfAborted(options.signal);
      try {
        release = await acquireLock(lockTarget, {
          realpath: false,
          stale: this.options.staleMs,
        });
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ELOCKED') {
          throw new WorktreeManagerError('STATE_ERROR', `Could not acquire lock "${name}".`, {
            cause: error,
          });
        }
        if (attempt >= this.options.retries) {
          throw new WorktreeManagerError('LOCK_TIMEOUT', `Timed out waiting for lock "${name}".`, {
            details: { lock: name, retries: this.options.retries },
          });
        }
        await delay(waitMs, options.signal);
        waitMs = Math.min(Math.round(waitMs * 1.5), this.options.retryMaxDelayMs);
      }
    }

    try {
      return await fn();
    } finally {
      await release();
    }
  }
}
