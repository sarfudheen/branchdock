import { promises as fs } from 'node:fs';
import path from 'node:path';
import { resolveGitCommonDir, parseGitWorktreesAt, shortBranchName } from './git.js';
import type { Worktree, WorktreeId } from './types.js';
import { pathExists, worktreeIdForPath } from '../util/paths.js';

export interface RegisteredWorktrees {
  commonDir: string;
  worktrees: Worktree[];
}

async function canonicalizeExistingOrResolve(targetPath: string): Promise<string> {
  const absolute = path.resolve(targetPath);
  try {
    return await fs.realpath(absolute);
  } catch {
    return absolute;
  }
}

/**
 * Reads the Git worktree list and builds Worktree objects. Git output is the
 * source of truth, independent of how the worktree was created.
 */
export async function listRegisteredWorktrees(startDir: string): Promise<RegisteredWorktrees> {
  const commonDir = await resolveGitCommonDir(startDir);
  const stanzas = await parseGitWorktreesAt(startDir);

  const paths = await Promise.all(stanzas.map((stanza) => canonicalizeExistingOrResolve(stanza.path)));
  const ids = paths.map((canonicalPath) => worktreeIdForPath(canonicalPath));
  const primaryId: WorktreeId | null = ids[0] ?? null;

  const worktrees: Worktree[] = [];
  for (let index = 0; index < stanzas.length; index += 1) {
    const stanza = stanzas[index];
    const canonicalPath = paths[index];
    const id = ids[index];
    if (stanza === undefined || canonicalPath === undefined || id === undefined) {
      continue;
    }
    const isMain = index === 0;
    const missingDirectory = !(await pathExists(canonicalPath));
    worktrees.push({
      id,
      path: canonicalPath,
      commonDir,
      branch: shortBranchName(stanza.branchRef),
      head: stanza.head,
      isMain,
      isBare: stanza.bare,
      isDetached: stanza.detached,
      isPrunable: stanza.prunable || missingDirectory,
      referenceWorktreeId: isMain ? null : primaryId,
    });
  }
  return { commonDir, worktrees };
}
