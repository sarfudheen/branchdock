export type PackageManager = 'npm' | 'pnpm' | 'yarn';

export type DependencyStrategy = 'auto' | 'symlink' | 'cached-install' | 'install';

export type ResolvedDependencyStrategy = Exclude<DependencyStrategy, 'auto'>;

/**
 * Everything that can change the content-addressable result of an install.
 * Two worktrees with the same `combined` hash can safely share dependencies
 * when the strategy rules allow it.
 */
export interface DependencyFingerprint {
  packageManager: PackageManager;
  nodeMajor: number;
  platform: NodeJS.Platform;
  arch: string;
  /** Lockfile file name at the repository root, or null when none exists. */
  lockfile: string | null;
  lockfileHash: string | null;
  /**
   * SHA-256 over package.json files, workspace config, and package manager
   * config files (.npmrc, .yarnrc.yml). Paths and contents are sorted.
   */
  manifestHash: string;
  /** SHA-256 over all fields above in a canonical form. */
  combined: string;
}

/**
 * Inputs used to choose a dependency strategy. These are recorded with the
 * decision so the rationale can be audited later.
 */
export interface DependencySignals {
  referenceWorktreePath: string;
  referenceHasNodeModules: boolean;
  /** Target fingerprint equals the reference fingerprint. */
  lockfileParity: boolean;
  platformMatches: boolean;
  nativeAddonsDetected: boolean;
  workspaceLayout: boolean;
  /**
   * True when state.db has a verified fingerprint for the reference worktree
   * that equals the computed reference fingerprint.
   */
  referenceVerified: boolean;
  /** True when the package manager cache or store is found. Null means unknown. */
  storeAvailable: boolean | null;
}

export interface DependencyDecision {
  strategy: ResolvedDependencyStrategy;
  /** Human-readable explanation stored in worktree metadata. */
  rationale: string;
  fingerprint: DependencyFingerprint;
  signals: DependencySignals;
}

export interface DependencyPreparationResult {
  decision: DependencyDecision;
  status: 'linked' | 'installed' | 'already-satisfied';
  /** Absolute path to the node_modules directory in the target worktree. */
  nodeModulesPath: string;
  durationMs: number;
  warnings: string[];
}
