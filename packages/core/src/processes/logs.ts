import { promises as fs } from 'node:fs';
import path from 'node:path';
import { errorMessage } from '../util/async.js';

export const LOG_ROTATE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_LOG_TAIL_LINES = 200;
export const DEFAULT_LOG_MAX_BYTES = 256 * 1024;
const HARD_MAX_LOG_BYTES = 10 * 1024 * 1024;

export function serviceLogFile(logsDir: string, worktreeId: string, serviceName: string): string {
  return path.join(logsDir, worktreeId, `${serviceName}.log`);
}

/**
 * Prepares the log file before a service spawn. Rotates to <file>.1 when the
 * current file is at least 10 MiB. Keeps one rotated generation.
 */
export async function prepareLogFile(logFile: string): Promise<void> {
  await fs.mkdir(path.dirname(logFile), { recursive: true, mode: 0o700 });
  try {
    const stats = await fs.stat(logFile);
    if (stats.size >= LOG_ROTATE_BYTES) {
      const rotated = `${logFile}.1`;
      await fs.rm(rotated, { force: true });
      await fs.rename(logFile, rotated);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}

export interface ReadLogTailOptions {
  tail?: number;
  maxBytes?: number;
}

/** Reads a bounded tail of the service log. Missing logs return "". */
export async function readLogTail(logFile: string, options: ReadLogTailOptions = {}): Promise<string> {
  const tail = Math.max(0, Math.floor(options.tail ?? DEFAULT_LOG_TAIL_LINES));
  const maxBytes = Math.min(
    HARD_MAX_LOG_BYTES,
    Math.max(1, Math.floor(options.maxBytes ?? DEFAULT_LOG_MAX_BYTES)),
  );

  let handle;
  try {
    handle = await fs.open(logFile, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return '';
    }
    throw error;
  }

  try {
    const stats = await handle.stat();
    if (stats.size === 0) {
      return '';
    }
    const start = Math.max(0, stats.size - maxBytes);
    const length = stats.size - start;
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    let text = buffer.subarray(0, bytesRead).toString('utf8');

    if (start > 0) {
      // Drop a partial first line unless the read started at a line boundary.
      const previousByte = Buffer.alloc(1);
      await handle.read(previousByte, 0, 1, start - 1);
      if (previousByte[0] !== 0x0a) {
        const firstNewline = text.indexOf('\n');
        text = firstNewline >= 0 ? text.slice(firstNewline + 1) : text;
      }
    }

    const lines = text.split(/\r?\n/);
    if (lines.length > 0 && lines[lines.length - 1] === '') {
      lines.pop();
    }
    if (tail === 0) {
      return '';
    }
    return lines.slice(-tail).join('\n');
  } catch (error) {
    throw new Error(`Could not read log file ${logFile}: ${errorMessage(error)}`);
  } finally {
    await handle.close();
  }
}

/**
 * Follows a log file from a byte offset. Used by stdout readiness probes and
 * EADDRINUSE detection while the child writes directly to the file.
 */
export class LogFollower {
  private offset = 0;

  constructor(private readonly logFile: string) {}

  /** Moves the read offset to the current end of the file. */
  async seekToEnd(): Promise<void> {
    try {
      this.offset = (await fs.stat(this.logFile)).size;
    } catch {
      this.offset = 0;
    }
  }

  async readNewText(): Promise<string> {
    let handle;
    try {
      handle = await fs.open(this.logFile, 'r');
    } catch {
      return '';
    }
    try {
      const stats = await handle.stat();
      if (stats.size < this.offset) {
        this.offset = 0;
      }
      if (stats.size === this.offset) {
        return '';
      }
      const length = stats.size - this.offset;
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, this.offset);
      this.offset += bytesRead;
      return buffer.subarray(0, bytesRead).toString('utf8');
    } finally {
      await handle.close();
    }
  }

  /** Checks the whole current log content (bounded) for a quick status probe. */
  async readRecentText(maxBytes = DEFAULT_LOG_MAX_BYTES): Promise<string> {
    return readLogTail(this.logFile, { tail: 100_000, maxBytes });
  }
}
