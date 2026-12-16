import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SqliteDriver } from './driver.js';
import { LockManager, type ResolvedLockManagerOptions } from './locks.js';
import {
  LOCKS_DIRECTORY_NAME,
  LOGS_DIRECTORY_NAME,
  MIGRATION_BOOTSTRAP_SQL,
  STATE_DB_FILENAME,
  STATE_DIRECTORY_NAME,
  STATE_MIGRATIONS,
  STATE_PRAGMAS,
} from './schema.js';
import { migrate, openNodeSqliteDriver } from './sqlite.js';
import { StateStore } from './store.js';

export interface RepoContext {
  readonly commonDir: string;
  readonly stateDir: string;
  readonly locksDir: string;
  readonly logsDir: string;
  readonly store: StateStore;
  readonly locks: LockManager;
  readonly driver: SqliteDriver;
  close(): void;
}

export interface OpenRepoContextOptions {
  lockOptions: ResolvedLockManagerOptions;
  now: () => Date;
}

/**
 * Opens the repository-scoped state store under
 * <git-common-dir>/worktree-manager/ and applies pending migrations under the
 * state lock.
 */
export async function openRepositoryContext(
  commonDir: string,
  options: OpenRepoContextOptions,
): Promise<RepoContext> {
  const stateDir = path.join(commonDir, STATE_DIRECTORY_NAME);
  const locksDir = path.join(stateDir, LOCKS_DIRECTORY_NAME);
  const logsDir = path.join(stateDir, LOGS_DIRECTORY_NAME);
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  await fs.mkdir(locksDir, { recursive: true, mode: 0o700 });
  await fs.mkdir(logsDir, { recursive: true, mode: 0o700 });

  const driver = await openNodeSqliteDriver(path.join(stateDir, STATE_DB_FILENAME), {
    pragmas: STATE_PRAGMAS,
  });
  const locks = new LockManager(locksDir, options.lockOptions);
  try {
    await locks.withLock('state', async () => {
      migrate(driver, STATE_MIGRATIONS, MIGRATION_BOOTSTRAP_SQL, options.now);
    });
  } catch (error) {
    driver.close();
    throw error;
  }

  return {
    commonDir,
    stateDir,
    locksDir,
    logsDir,
    driver,
    locks,
    store: new StateStore(driver, options.now),
    close(): void {
      driver.close();
    },
  };
}
