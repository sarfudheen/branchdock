import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { WorktreeManagerError } from '../errors.js';
import { canonicalizePath } from '../util/paths.js';

const execFileAsync = promisify(execFile);

export interface GitResult {
  stdout: string;
  stderr: string;
}

export async function runGit(args: readonly string[], cwd: string): Promise<GitResult> {
  try {
    const { stdout, stderr } = await execFileAsync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    return { stdout, stderr };
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { stderr?: string; stdout?: string; code?: number | string };
    const stderr = typeof err.stderr === 'string' ? err.stderr.trim() : '';
    if (/not a git repository/i.test(stderr)) {
      throw new WorktreeManagerError('NOT_A_GIT_REPOSITORY', `Not a Git repository: ${cwd}`, { cause: error });
    }
    if (err.code === 'ENOENT') {
      throw new WorktreeManagerError('GIT_COMMAND_FAILED', 'Git executable was not found on PATH.', {
        cause: error,
      });
    }
    throw new WorktreeManagerError(
      'GIT_COMMAND_FAILED',
      `Git command failed: git ${args.join(' ')}${stderr.length > 0 ? ` (${stderr.split('\n')[0]})` : ''}`,
      { cause: error },
    );
  }
}

export interface PorcelainWorktree {
  path: string;
  head: string | null;
  branchRef: string | null;
  bare: boolean;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
}

/**
 * Parses `git worktree list --porcelain`. Stanzas are separated by blank
 * lines. Unknown attributes are ignored for forward compatibility.
 */
export function parseWorktreePorcelain(output: string): PorcelainWorktree[] {
  const result: PorcelainWorktree[] = [];
  let current: PorcelainWorktree | null = null;

  const pushCurrent = (): void => {
    if (current !== null && current.path.length > 0) {
      result.push(current);
    }
    current = null;
  };

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line.trim().length === 0) {
      pushCurrent();
      continue;
    }
    if (line.startsWith('worktree ')) {
      pushCurrent();
      current = {
        path: line.slice('worktree '.length),
        head: null,
        branchRef: null,
        bare: false,
        detached: false,
        locked: false,
        prunable: false,
      };
      continue;
    }
    if (current === null) {
      continue;
    }
    if (line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length).trim() || null;
    } else if (line.startsWith('branch ')) {
      current.branchRef = line.slice('branch '.length).trim() || null;
    } else if (line === 'bare') {
      current.bare = true;
    } else if (line === 'detached') {
      current.detached = true;
    } else if (line === 'locked' || line.startsWith('locked ')) {
      current.locked = true;
    } else if (line === 'prunable' || line.startsWith('prunable ')) {
      current.prunable = true;
    }
  }
  pushCurrent();
  return result;
}

export function shortBranchName(branchRef: string | null): string | null {
  if (branchRef === null) {
    return null;
  }
  return branchRef.startsWith('refs/heads/') ? branchRef.slice('refs/heads/'.length) : branchRef;
}

/** Resolves the shared Git common directory for a path inside a repository. */
export async function resolveGitCommonDir(startDir: string): Promise<string> {
  const cwd = await canonicalizePath(startDir);
  let output: string;
  try {
    const result = await runGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd);
    output = result.stdout.trim();
  } catch (error) {
    if (error instanceof WorktreeManagerError && error.code === 'GIT_COMMAND_FAILED') {
      // Older Git versions do not support --path-format.
      const result = await runGit(['rev-parse', '--git-common-dir'], cwd);
      output = result.stdout.trim();
    } else {
      throw error;
    }
  }
  const resolved = path.resolve(cwd, output);
  try {
    return await fs.realpath(resolved);
  } catch {
    return resolved;
  }
}

export async function parseGitWorktreesAt(startDir: string): Promise<PorcelainWorktree[]> {
  const result = await runGit(['worktree', 'list', '--porcelain'], startDir);
  return parseWorktreePorcelain(result.stdout);
}

/** True when Git tracks the given path relative to cwd. */
export async function isGitPathTracked(cwd: string, relativePath: string): Promise<boolean> {
  try {
    await execFileAsync('git', ['-C', cwd, 'ls-files', '--error-unmatch', '--', relativePath], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return true;
  } catch (error) {
    const code = (error as { code?: number | string }).code;
    if (code === 1) {
      return false;
    }
    throw new WorktreeManagerError('GIT_COMMAND_FAILED', `Could not check whether Git tracks ${relativePath}.`, {
      cause: error,
    });
  }
}
