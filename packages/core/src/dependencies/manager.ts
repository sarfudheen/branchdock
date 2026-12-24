import { promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import type { WorktreeManagerConfig } from '../configuration/schema.js';
import { WorktreeManagerError, isWorktreeManagerError } from '../errors.js';
import type { Logger } from '../logging/types.js';
import { runCommand } from '../processes/run-command.js';
import type { WorktreeRow } from '../state/schema.js';
import { errorMessage, throwIfAborted } from '../util/async.js';
import { removeLink } from '../util/paths.js';
import {
  computeDependencyFingerprint,
  detectNativeAddons,
  detectPackageManager,
  type PackageManagerDetection,
} from './fingerprint.js';
import { buildInstallCommand, selectDependencyStrategy } from './strategy.js';
import type {
  DependencyFingerprint,
  DependencyPreparationResult,
  DependencyStrategy,
  PackageManager,
} from './types.js';
import { collectPackageJsonDirs, collectWorkspaceDirectories } from './workspace.js';

export interface PrepareDependenciesParams {
  targetPath: string;
  referencePath: string;
  targetRow: WorktreeRow | null;
  referenceRow: WorktreeRow | null;
  config: WorktreeManagerConfig;
  requested: DependencyStrategy;
  force: boolean;
  adoptExisting?: boolean;
  signal?: AbortSignal;
  logger: Logger;
}

export interface PrepareDependenciesResult {
  result: DependencyPreparationResult;
  nodeModulesKind: 'symlink' | 'installed' | 'pre-existing';
  packageManager: PackageManager;
  yarnBerry: boolean;
  hasLockfile: boolean;
}

async function lstatOrNull(targetPath: string): Promise<Stats | null> {
  try {
    return await fs.lstat(targetPath);
  } catch {
    return null;
  }
}

async function pathIsDirectory(targetPath: string): Promise<boolean> {
  try {
    return (await fs.stat(targetPath)).isDirectory();
  } catch {
    return false;
  }
}

async function existingDependenciesMatch(
  kind: 'symlink' | 'installed' | 'pre-existing',
  nodeModulesPath: string,
  stats: Stats,
): Promise<boolean> {
  if (kind === 'symlink') {
    if (!stats.isSymbolicLink()) {
      return false;
    }
    return pathIsDirectory(nodeModulesPath);
  }
  if (kind === 'pre-existing') {
    return pathIsDirectory(nodeModulesPath);
  }
  return stats.isDirectory() && !stats.isSymbolicLink();
}

/** Removes node_modules in the target worktree without following links. */
export async function removeTargetNodeModules(nodeModulesPath: string): Promise<void> {
  const stats = await lstatOrNull(nodeModulesPath);
  if (stats === null) {
    return;
  }
  if (stats.isSymbolicLink()) {
    await removeLink(nodeModulesPath);
    return;
  }
  if (stats.isDirectory()) {
    await fs.rm(nodeModulesPath, { recursive: true, force: true });
    return;
  }
  await fs.unlink(nodeModulesPath);
}

function outputTail(output: string, maxChars = 1500): string {
  const trimmed = output.trim();
  return trimmed.length > maxChars ? trimmed.slice(trimmed.length - maxChars) : trimmed;
}

async function symlinkDependencies(
  targetNodeModules: string,
  referenceNodeModules: string,
): Promise<void> {
  await fs.symlink(referenceNodeModules, targetNodeModules, process.platform === 'win32' ? 'junction' : 'dir');
}

async function readNormalizedText(filePath: string): Promise<string | null> {
  try {
    return (await fs.readFile(filePath, 'utf8')).replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
}

async function subpackageManifestsMatch(
  targetSubDir: string,
  referenceSubDir: string,
): Promise<boolean> {
  for (const filename of ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']) {
    const [targetContent, refContent] = await Promise.all([
      readNormalizedText(path.join(targetSubDir, filename)),
      readNormalizedText(path.join(referenceSubDir, filename)),
    ]);
    if (targetContent !== refContent) {
      return false;
    }
  }
  return true;
}

/**
 * In multi-package repositories without root workspaces (e.g. backend/ and
 * frontend/ each managing their own node_modules), link matching subfolder
 * node_modules from the reference worktree when absent in the target.
 */
async function linkSubpackageDependencies(
  targetPath: string,
  referencePath: string,
  workspaceRelatives: ReadonlySet<string>,
  warnings: string[],
): Promise<void> {
  if (path.resolve(targetPath) === path.resolve(referencePath)) {
    return;
  }
  const subDirs = await collectPackageJsonDirs(targetPath);
  for (const relative of subDirs) {
    if (workspaceRelatives.has(relative)) {
      continue;
    }
    const parts = relative.split('/');
    const targetSub = path.join(targetPath, ...parts);
    const refSub = path.join(referencePath, ...parts);
    const targetNm = path.join(targetSub, 'node_modules');
    const refNm = path.join(refSub, 'node_modules');
    if ((await lstatOrNull(targetNm)) !== null || !(await pathIsDirectory(refNm))) {
      continue;
    }
    if (!(await subpackageManifestsMatch(targetSub, refSub))) {
      warnings.push(
        `Skipped linking ${relative}/node_modules because its manifest/lockfile differs from the reference worktree.`,
      );
      continue;
    }
    try {
      await symlinkDependencies(targetNm, refNm);
    } catch (error) {
      warnings.push(`Could not link ${relative}/node_modules: ${errorMessage(error)}`);
    }
  }
}

export async function prepareDependencies(
  params: PrepareDependenciesParams,
): Promise<PrepareDependenciesResult> {
  const startedAt = Date.now();
  const { targetPath, referencePath, targetRow, referenceRow, config, signal, logger } = params;
  throwIfAborted(signal);

  const isSameWorktree = path.resolve(targetPath) === path.resolve(referencePath);
  const targetDetection: PackageManagerDetection = await detectPackageManager(
    targetPath,
    config.packageManager,
  );
  const targetFingerprint = await computeDependencyFingerprint(targetPath, targetDetection);

  let referenceDetection: PackageManagerDetection;
  let referenceFingerprint: DependencyFingerprint;
  if (isSameWorktree) {
    referenceDetection = targetDetection;
    referenceFingerprint = targetFingerprint;
  } else {
    referenceDetection = await detectPackageManager(referencePath, 'auto');
    referenceFingerprint = await computeDependencyFingerprint(referencePath, referenceDetection);
  }

  const referenceNodeModules = path.join(referencePath, 'node_modules');
  const targetNodeModules = path.join(targetPath, 'node_modules');
  const referenceHasNodeModules = await pathIsDirectory(referenceNodeModules);
  const referenceVerified =
    !isSameWorktree &&
    referenceRow !== null &&
    referenceRow.preparation_status === 'ready' &&
    referenceRow.dependency_fingerprint !== null &&
    referenceRow.dependency_fingerprint === referenceFingerprint.combined;

  const nativeAddonsDetected = await detectNativeAddons(targetPath, referenceNodeModules);
  const hasLockfile = targetDetection.lockfile !== null;
  const workspaceDirs = await collectWorkspaceDirectories(targetPath);
  const workspaceRelatives = new Set(workspaceDirs.map((entry) => entry.relative));
  const hasWorkspaceLayout = workspaceDirs.length > 1;

  const choice = selectDependencyStrategy({
    requested: params.requested,
    targetFingerprint,
    reference: {
      path: referencePath,
      fingerprint: referenceFingerprint,
      hasNodeModules: referenceHasNodeModules,
      verified: referenceVerified,
      isSameWorktree,
    },
    nativeAddonsDetected,
    hasLockfile,
    hasWorkspaceLayout,
  });

  const warnings = [...choice.warnings];
  const existingTarget = await lstatOrNull(targetNodeModules);

  if (existingTarget !== null && !params.force) {
    const recordedKind = targetRow?.node_modules_kind;
    const recordedFingerprint = targetRow?.dependency_fingerprint;
    const valid =
      targetRow?.preparation_status === 'ready' &&
      recordedFingerprint === targetFingerprint.combined &&
      (recordedKind === 'symlink' || recordedKind === 'installed' || recordedKind === 'pre-existing') &&
      (await existingDependenciesMatch(recordedKind, targetNodeModules, existingTarget));

    if (valid) {
      return {
        result: {
          decision: choice.decision,
          status: 'already-satisfied',
          nodeModulesPath: targetNodeModules,
          durationMs: Date.now() - startedAt,
          warnings,
        },
        nodeModulesKind: recordedKind,
        packageManager: targetDetection.packageManager,
        yarnBerry: targetDetection.yarnBerry,
        hasLockfile,
      };
    }

    if (params.adoptExisting && (await pathIsDirectory(targetNodeModules))) {
      const adoptedNote =
        'Adopting pre-existing node_modules directory in target worktree.';
      return {
        result: {
          decision: {
            ...choice.decision,
            rationale: `${choice.decision.rationale} ${adoptedNote}`,
          },
          status: 'already-satisfied',
          nodeModulesPath: targetNodeModules,
          durationMs: Date.now() - startedAt,
          warnings,
        },
        nodeModulesKind: 'pre-existing',
        packageManager: targetDetection.packageManager,
        yarnBerry: targetDetection.yarnBerry,
        hasLockfile,
      };
    }

    throw new WorktreeManagerError(
      'DEPENDENCY_CONFLICT',
      `Target worktree already has node_modules (${targetNodeModules}) that is not recorded as a matching install. Use force to replace it.`,
      { details: { path: targetPath } },
    );
  }

  if (existingTarget !== null) {
    await removeTargetNodeModules(targetNodeModules);
  }

  const duration = (): number => Date.now() - startedAt;

  if (choice.decision.strategy === 'symlink') {
    if (!referenceHasNodeModules) {
      throw new WorktreeManagerError(
        'DEPENDENCY_CONFLICT',
        `Reference worktree has no node_modules directory to link: ${referenceNodeModules}`,
      );
    }
    try {
      await symlinkDependencies(targetNodeModules, referenceNodeModules);
    } catch (error) {
      throw new WorktreeManagerError(
        'DEPENDENCY_INSTALL_FAILED',
        `Could not link node_modules from ${referencePath}: ${errorMessage(error)}`,
        { cause: error },
      );
    }
    await linkSubpackageDependencies(targetPath, referencePath, workspaceRelatives, warnings);
    logger.debug('Dependencies linked to reference worktree', {
      worktree: targetPath,
      reference: referencePath,
      strategy: 'symlink',
    });
    return {
      result: {
        decision: choice.decision,
        status: 'linked',
        nodeModulesPath: targetNodeModules,
        durationMs: duration(),
        warnings,
      },
      nodeModulesKind: 'symlink',
      packageManager: targetDetection.packageManager,
      yarnBerry: targetDetection.yarnBerry,
      hasLockfile,
    };
  }

  const command = buildInstallCommand({
    packageManager: targetDetection.packageManager,
    yarnBerry: targetDetection.yarnBerry,
    mode: choice.decision.strategy,
    hasLockfile,
  });

  let run;
  try {
    run = await runCommand({
      command: command.command,
      args: command.args,
      cwd: targetPath,
      env: process.env,
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error) {
    if (isWorktreeManagerError(error)) {
      throw error;
    }
    throw new WorktreeManagerError(
      'DEPENDENCY_INSTALL_FAILED',
      `Could not start ${command.command}: ${errorMessage(error)}`,
      { cause: error },
    );
  }

  if (run.exitCode !== 0) {
    const tail = outputTail(run.output);
    throw new WorktreeManagerError(
      'DEPENDENCY_INSTALL_FAILED',
      `Dependency installation failed (${command.command} ${command.args.join(' ')}), exit code ${run.exitCode ?? 'null'}.${tail.length > 0 ? `\n${tail}` : ''}`,
      { details: { exitCode: run.exitCode ?? -1, packageManager: targetDetection.packageManager } },
    );
  }

  // npm ci can skip creating node_modules when there are no dependencies.
  if (!(await pathIsDirectory(targetNodeModules))) {
    await fs.mkdir(targetNodeModules, { recursive: true });
  }
  await linkSubpackageDependencies(targetPath, referencePath, workspaceRelatives, warnings);

  logger.debug('Dependencies installed', {
    worktree: targetPath,
    strategy: choice.decision.strategy,
    packageManager: targetDetection.packageManager,
    durationMs: duration(),
  });

  return {
    result: {
      decision: choice.decision,
      status: 'installed',
      nodeModulesPath: targetNodeModules,
      durationMs: duration(),
      warnings,
    },
    nodeModulesKind: 'installed',
    packageManager: targetDetection.packageManager,
    yarnBerry: targetDetection.yarnBerry,
    hasLockfile,
  };
}
