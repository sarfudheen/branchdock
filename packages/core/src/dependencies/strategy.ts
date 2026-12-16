import { WorktreeManagerError } from '../errors.js';
import type {
  DependencyDecision,
  DependencyFingerprint,
  DependencyStrategy,
} from './types.js';

export interface StrategyReference {
  path: string;
  fingerprint: DependencyFingerprint | null;
  hasNodeModules: boolean;
  /** True when state.db has a verified fingerprint matching this reference. */
  verified: boolean;
  isSameWorktree: boolean;
}

export interface StrategyInput {
  requested: DependencyStrategy;
  targetFingerprint: DependencyFingerprint;
  reference: StrategyReference;
  nativeAddonsDetected: boolean;
  hasLockfile: boolean;
  hasWorkspaceLayout: boolean;
}

export interface StrategyChoice {
  decision: DependencyDecision;
  warnings: string[];
}

/**
 * Pure strategy selector. Auto rules match docs/architecture.md section 7.3:
 * symlink only with a verified, same-fingerprint, non-native reference.
 */
export function selectDependencyStrategy(input: StrategyInput): StrategyChoice {
  const { requested, targetFingerprint, reference, nativeAddonsDetected, hasLockfile } = input;
  const referencePrint = reference.fingerprint;
  const lockfileParity = referencePrint !== null && referencePrint.combined === targetFingerprint.combined;
  const platformMatches =
    referencePrint !== null &&
    referencePrint.platform === targetFingerprint.platform &&
    referencePrint.arch === targetFingerprint.arch &&
    referencePrint.nodeMajor === targetFingerprint.nodeMajor;

  const signals = {
    referenceWorktreePath: reference.path,
    referenceHasNodeModules: reference.hasNodeModules,
    lockfileParity,
    platformMatches,
    nativeAddonsDetected,
    workspaceLayout: input.hasWorkspaceLayout,
    referenceVerified: reference.verified,
    storeAvailable: null,
  };

  const warnings: string[] = [];
  let strategy: 'symlink' | 'cached-install' | 'install';
  let rationale: string;

  if (requested === 'symlink') {
    if (reference.isSameWorktree) {
      throw new WorktreeManagerError(
        'DEPENDENCY_CONFLICT',
        'Cannot symlink dependencies: the target worktree is its own reference worktree.',
      );
    }
    if (!hasLockfile) {
      throw new WorktreeManagerError(
        'DEPENDENCY_CONFLICT',
        'Cannot symlink dependencies: the repository has no lockfile to verify lockfile parity.',
      );
    }
    if (!reference.hasNodeModules) {
      throw new WorktreeManagerError(
        'DEPENDENCY_CONFLICT',
        'Cannot symlink dependencies: the reference worktree has no node_modules directory.',
      );
    }
    if (!lockfileParity) {
      throw new WorktreeManagerError(
        'DEPENDENCY_CONFLICT',
        `Cannot symlink dependencies: the dependency fingerprint differs from the reference worktree (${reference.path}). Use cached-install or install, or update the reference worktree.`,
      );
    }
    strategy = 'symlink';
    rationale = 'symlink: requested by configuration; lockfile and manifest fingerprints match the reference worktree.';
    if (!reference.verified) {
      warnings.push(
        'Reference worktree dependencies are not verified in state.db; linked because dependencyStrategy is set to symlink.',
      );
    }
  } else if (requested === 'cached-install') {
    strategy = 'cached-install';
    rationale = 'cached-install: requested by configuration.';
  } else if (requested === 'install') {
    strategy = 'install';
    rationale = 'install: requested by configuration.';
  } else if (!hasLockfile) {
    strategy = 'install';
    rationale = 'install: no lockfile was found, so a clean install is required.';
  } else if (reference.isSameWorktree) {
    strategy = 'cached-install';
    rationale = 'cached-install: target worktree is the reference worktree; symlink is not possible.';
  } else if (!reference.hasNodeModules) {
    strategy = 'cached-install';
    rationale = 'cached-install: reference worktree has no node_modules directory to link.';
  } else if (!lockfileParity) {
    strategy = 'cached-install';
    rationale = 'cached-install: dependency fingerprint differs from the reference worktree.';
  } else if (nativeAddonsDetected) {
    strategy = 'cached-install';
    rationale = 'cached-install: native addons detected; symlink is skipped to keep ABI-specific binaries safe.';
  } else if (!reference.verified) {
    strategy = 'cached-install';
    rationale = 'cached-install: reference worktree dependencies are not verified in state.db.';
  } else {
    strategy = 'symlink';
    rationale =
      'symlink: lockfile and manifest fingerprints match the verified reference worktree; no native addons detected.';
  }

  return {
    decision: { strategy, rationale, fingerprint: targetFingerprint, signals },
    warnings,
  };
}

export interface InstallCommandInput {
  packageManager: 'npm' | 'pnpm' | 'yarn';
  yarnBerry: boolean;
  mode: 'cached-install' | 'install';
  hasLockfile: boolean;
}

/** Returns the fixed argv for package manager installs (no shell). */
export function buildInstallCommand(input: InstallCommandInput): { command: string; args: string[] } {
  const { packageManager, yarnBerry, mode, hasLockfile } = input;
  const preferOffline = mode === 'cached-install';

  if (packageManager === 'pnpm') {
    const args = ['install'];
    if (preferOffline) {
      args.push('--prefer-offline');
    }
    if (hasLockfile) {
      args.push('--frozen-lockfile');
    }
    return { command: 'pnpm', args };
  }

  if (packageManager === 'npm') {
    const args = hasLockfile ? ['ci'] : ['install'];
    if (preferOffline) {
      args.push('--prefer-offline');
    }
    args.push('--no-audit', '--no-fund');
    return { command: 'npm', args };
  }

  if (yarnBerry) {
    return { command: 'yarn', args: hasLockfile ? ['install', '--immutable'] : ['install'] };
  }
  const args = ['install'];
  if (preferOffline) {
    args.push('--prefer-offline');
  }
  if (hasLockfile) {
    args.push('--frozen-lockfile');
  }
  return { command: 'yarn', args };
}
