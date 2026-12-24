/**
 * @branchdock/core public API.
 *
 * Phase 1 defines the contract only: domain types, the engine interface,
 * configuration schema, and state schema. The implementation is added in
 * Phase 2. No VS Code or other client dependency may be imported here.
 */

export * from './common.js';
export * from './errors.js';
export * from './engine.js';

export * from './worktree/types.js';
export * from './dependencies/types.js';
export * from './environment/types.js';
export * from './ports/types.js';
export * from './processes/types.js';
export * from './events/types.js';
export * from './logging/types.js';

export * from './configuration/schema.js';
export {
  CONFIG_FILENAME,
  REPO_CONFIG_FILENAME,
  loadWorktreeConfig,
  repoConfigPath,
  resolveRepoConfigPath,
} from './configuration/load.js';
export { resolveServiceDefinitions, type ResolvedServiceDefinition } from './configuration/services.js';
export { detectPackageManager, type PackageManagerDetection } from './dependencies/fingerprint.js';
export * from './state/driver.js';
export * from './state/schema.js';

export { createWorktreeEnvironmentEngine } from './engine-impl.js';
export { createLogger, createSilentLogger } from './logging/logger.js';
export { createEventBus } from './events/bus.js';
