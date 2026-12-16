export type EnvironmentSkipReason = 'excluded' | 'exists' | 'missing' | 'not-regular-file';

/**
 * Result of environment file preparation. Only file names and variable names
 * are reported. Values never leave the generated env file.
 */
export interface EnvironmentPreparationResult {
  /** Relative paths of files copied from the reference worktree. */
  copiedFiles: string[];
  skippedFiles: { file: string; reason: EnvironmentSkipReason }[];
  /** Relative path of the generated local override file. */
  generatedEnvFile: string;
  /** Names of variables written to the generated file, without values. */
  generatedEnvVariables: string[];
  /** True when the generated file entry was added to .git/info/exclude. */
  gitExcludeUpdated: boolean;
}
