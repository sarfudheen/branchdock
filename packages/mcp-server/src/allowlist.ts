import { promises as fs } from 'node:fs';
import path from 'node:path';
import { WorktreeManagerError } from '@worktree-manager/core';

export class PathNotAllowedError extends Error {
  readonly code = 'PATH_NOT_ALLOWED';
  readonly details: { path: string };

  constructor(requestedPath: string) {
    super('Path is outside the allowed roots.');
    this.name = 'PathNotAllowedError';
    this.details = { path: requestedPath };
  }
}

export interface AllowedRoots {
  readonly roots: readonly string[];
}

/**
 * Parses and canonicalizes WORKTREE_MANAGER_ALLOWED_ROOTS. The value is a
 * list of absolute directory paths separated by the platform path delimiter.
 * An unset or empty value is an error: the server never starts without an
 * allowlist.
 */
export async function loadAllowedRoots(envValue: string | undefined): Promise<AllowedRoots> {
  const entries = (envValue ?? '')
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (entries.length === 0) {
    throw new Error(
      `WORKTREE_MANAGER_ALLOWED_ROOTS is not set or empty. Set it to absolute directory paths separated by "${path.delimiter}".`,
    );
  }
  const roots: string[] = [];
  for (const entry of entries) {
    if (!path.isAbsolute(entry)) {
      throw new Error(`Allowed root must be an absolute path: ${entry}`);
    }
    let canonical: string;
    try {
      canonical = await fs.realpath(entry);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Allowed root cannot be resolved: ${entry} (${message})`);
    }
    const stats = await fs.stat(canonical);
    if (!stats.isDirectory()) {
      throw new Error(`Allowed root is not a directory: ${entry}`);
    }
    if (!roots.includes(canonical)) {
      roots.push(canonical);
    }
  }
  return { roots };
}

export function isPathInsideRoots(canonicalPath: string, allowedRoots: AllowedRoots): boolean {
  return allowedRoots.roots.some((root) => {
    const relative = path.relative(root, canonicalPath);
    return (
      relative === '' ||
      (relative !== '..' &&
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative))
    );
  });
}

/**
 * Resolves a tool path to its canonical form and checks it against the
 * allowlist. Symlinks are resolved before the check, so a link inside an
 * allowed root cannot reach a target outside the roots.
 */
export async function resolveAllowedPath(
  requestedPath: string,
  allowedRoots: AllowedRoots,
): Promise<string> {
  if (requestedPath.trim().length === 0 || requestedPath.includes('\0')) {
    throw new WorktreeManagerError('INVALID_PATH', 'Path must not be empty or contain NUL bytes.');
  }
  const absolute = path.resolve(requestedPath);
  let canonical: string;
  try {
    canonical = await fs.realpath(absolute);
  } catch (error) {
    // Check the lexical location so the error does not reveal whether an
    // outside path exists.
    if (!isPathInsideRoots(absolute, allowedRoots)) {
      throw new PathNotAllowedError(requestedPath);
    }
    throw new WorktreeManagerError(
      'INVALID_PATH',
      `Path does not exist or cannot be resolved: ${absolute}`,
      { cause: error },
    );
  }
  if (!isPathInsideRoots(canonical, allowedRoots)) {
    throw new PathNotAllowedError(requestedPath);
  }
  return canonical;
}
