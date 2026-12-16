import { promises as fs } from 'node:fs';
import path from 'node:path';
import { errorMessage } from '../util/async.js';
import { WorktreeManagerError } from '../errors.js';
import {
  formatConfigError,
  worktreeManagerConfigSchema,
  type WorktreeManagerConfig,
} from './schema.js';

export const CONFIG_FILENAME = '.worktree-manager.json';

export interface LoadedWorktreeConfig {
  config: WorktreeManagerConfig;
  source: 'file' | 'defaults';
  filePath: string | null;
}

/** Loads and validates .worktree-manager.json from the worktree root. */
export async function loadWorktreeConfig(worktreePath: string): Promise<LoadedWorktreeConfig> {
  const filePath = path.join(worktreePath, CONFIG_FILENAME);
  let text: string;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { config: worktreeManagerConfigSchema.parse({}), source: 'defaults', filePath: null };
    }
    throw new WorktreeManagerError('CONFIG_INVALID', `Could not read ${CONFIG_FILENAME}: ${errorMessage(error)}`, {
      cause: error,
    });
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new WorktreeManagerError('CONFIG_INVALID', `Invalid JSON in ${CONFIG_FILENAME}: ${errorMessage(error)}`, {
      cause: error,
    });
  }

  const result = worktreeManagerConfigSchema.safeParse(raw);
  if (!result.success) {
    throw new WorktreeManagerError('CONFIG_INVALID', formatConfigError(result.error), { cause: result.error });
  }
  return { config: result.data, source: 'file', filePath };
}
