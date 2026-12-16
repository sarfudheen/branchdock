import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { WorktreeManagerError } from '../errors.js';

/** Canonical absolute path: resolves symlinks when the path exists. */
export async function canonicalizePath(inputPath: string): Promise<string> {
  if (inputPath.trim().length === 0 || inputPath.includes('\0')) {
    throw new WorktreeManagerError('INVALID_PATH', 'Path must not be empty or contain NUL bytes.');
  }
  const absolute = path.resolve(inputPath);
  try {
    return await fs.realpath(absolute);
  } catch (error) {
    throw new WorktreeManagerError('INVALID_PATH', `Path does not exist or cannot be resolved: ${absolute}`, {
      cause: error,
    });
  }
}

/** Normalizes a path for stable comparison and hashing. */
export function normalizeForCompare(canonicalPath: string, platform: NodeJS.Platform = process.platform): string {
  const normalized = path.normalize(canonicalPath);
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function worktreeIdForPath(canonicalPath: string, platform: NodeJS.Platform = process.platform): string {
  const normalized = normalizeForCompare(canonicalPath, platform);
  return `wt_${createHash('sha256').update(normalized).digest('hex').slice(0, 16)}`;
}

/** True when candidate is the base directory or a path inside it. */
export function isPathInside(base: string, candidate: string): boolean {
  const relative = path.relative(base, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function ensureDir(dirPath: string, mode?: number): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true, ...(mode === undefined ? {} : { mode }) });
}

/** Removes a symlink or directory junction without touching its target. */
export async function removeLink(linkPath: string): Promise<void> {
  try {
    await fs.unlink(linkPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EISDIR') {
      await fs.rmdir(linkPath);
      return;
    }
    throw error;
  }
}
