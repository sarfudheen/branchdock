import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { promisify } from 'node:util';
import type { ManagedProcessRecord } from './types.js';

const execFileAsync = promisify(execFile);

export interface ProcessInspector {
  isAlive(pid: number): boolean;
  /** OS start identity for the PID, or null when the process is gone. */
  getStartToken(pid: number): Promise<string | null>;
}

export type ProcessOwnershipStatus = 'owned' | 'dead' | 'mismatch';

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function linuxStartToken(pid: number): Promise<string | null> {
  try {
    const [bootId, stat] = await Promise.all([
      fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
      fs.readFile(`/proc/${pid}/stat`, 'utf8'),
    ]);
    const closeParen = stat.lastIndexOf(')');
    if (closeParen < 0) {
      return null;
    }
    // Fields after comm start at field 3 (state); starttime is field 22.
    const fields = stat.slice(closeParen + 1).trim().split(/\s+/);
    const startTime = fields[19];
    if (startTime === undefined) {
      return null;
    }
    return `${bootId.trim()}:${startTime}`;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ESRCH') {
      return null;
    }
    throw error;
  }
}

async function psStartToken(pid: number): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      windowsHide: true,
    });
    const token = stdout.trim();
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

async function windowsStartToken(pid: number): Promise<string | null> {
  try {
    const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}"; if ($p) { $p.CreationDate.ToUniversalTime().ToString("o") }`;
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true },
    );
    const token = stdout.trim();
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

export async function getOsStartToken(pid: number): Promise<string | null> {
  if (process.platform === 'linux') {
    return linuxStartToken(pid);
  }
  if (process.platform === 'win32') {
    return windowsStartToken(pid);
  }
  return psStartToken(pid);
}

export const defaultProcessInspector: ProcessInspector = {
  isAlive: isPidAlive,
  getStartToken: getOsStartToken,
};

/**
 * Pure ownership check against an inspector. "mismatch" means the PID now
 * belongs to a different process and must never be signalled.
 */
export async function checkProcessOwnership(
  record: Pick<ManagedProcessRecord, 'pid' | 'startToken'>,
  inspector: ProcessInspector = defaultProcessInspector,
): Promise<ProcessOwnershipStatus> {
  if (!inspector.isAlive(record.pid)) {
    return 'dead';
  }
  const currentToken = await inspector.getStartToken(record.pid);
  if (currentToken === null) {
    return inspector.isAlive(record.pid) ? 'mismatch' : 'dead';
  }
  return currentToken === record.startToken ? 'owned' : 'mismatch';
}

export function commandSignature(argv: readonly string[], cwd: string): string {
  return createHash('sha256').update(JSON.stringify({ argv, cwd })).digest('hex');
}
