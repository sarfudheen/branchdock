import { promises as fs } from 'node:fs';
import path from 'node:path';
import { errorMessage } from '../util/async.js';
import { WorktreeManagerError } from '../errors.js';
import { STATE_DIRECTORY_NAME } from '../state/schema.js';
import { canonicalizePath } from '../util/paths.js';
import { resolveGitCommonDir } from '../worktree/git.js';
import {
  formatConfigError,
  worktreeManagerConfigSchema,
  type WorktreeManagerConfig,
} from './schema.js';

export const CONFIG_FILENAME = '.branchdock.json';
export const REPO_CONFIG_FILENAME = 'config.json';

export interface LoadedWorktreeConfig {
  config: WorktreeManagerConfig;
  source: 'file' | 'defaults';
  filePath: string | null;
}

/** Returns the shared, git-ignored per-repository Branchdock config path. */
export function repoConfigPath(commonDir: string): string {
  return path.join(commonDir, STATE_DIRECTORY_NAME, REPO_CONFIG_FILENAME);
}

/** Resolves the shared per-repository Branchdock config path for a worktree. */
export async function resolveRepoConfigPath(worktreePath: string): Promise<string> {
  const canonical = await canonicalizePath(worktreePath);
  const commonDir = await resolveGitCommonDir(canonical);
  return repoConfigPath(commonDir);
}

async function readAndParseConfigFile(filePath: string): Promise<WorktreeManagerConfig | null> {
  let text: string;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw new WorktreeManagerError(
      'CONFIG_INVALID',
      `Could not read ${path.basename(filePath)}: ${errorMessage(error)}`,
      { cause: error },
    );
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new WorktreeManagerError(
      'CONFIG_INVALID',
      `Invalid JSON in ${path.basename(filePath)}: ${errorMessage(error)}`,
      { cause: error },
    );
  }

  const result = worktreeManagerConfigSchema.safeParse(raw);
  if (!result.success) {
    throw new WorktreeManagerError('CONFIG_INVALID', formatConfigError(result.error), {
      cause: result.error,
    });
  }
  return result.data;
}

/**
 * Loads configuration for a worktree using precedence:
 * 1. <worktree>/.branchdock.json (optional committed override)
 * 2. <git-common-dir>/branchdock/config.json (shared repo-local config, zero git noise)
 * 3. Built-in defaults / auto-discovery
 */
export async function loadWorktreeConfig(
  worktreePath: string,
  commonDir?: string,
): Promise<LoadedWorktreeConfig> {
  const worktreeFilePath = path.join(worktreePath, CONFIG_FILENAME);
  const worktreeConfig = await readAndParseConfigFile(worktreeFilePath);
  if (worktreeConfig !== null) {
    return { config: worktreeConfig, source: 'file', filePath: worktreeFilePath };
  }

  let resolvedCommonDir = commonDir;
  if (resolvedCommonDir === undefined) {
    try {
      resolvedCommonDir = await resolveGitCommonDir(worktreePath);
    } catch {
      resolvedCommonDir = undefined;
    }
  }
  if (resolvedCommonDir !== undefined) {
    const sharedPath = repoConfigPath(resolvedCommonDir);
    const sharedConfig = await readAndParseConfigFile(sharedPath);
    if (sharedConfig !== null) {
      return { config: sharedConfig, source: 'file', filePath: sharedPath };
    }
  }

  return { config: worktreeManagerConfigSchema.parse({}), source: 'defaults', filePath: null };
}
