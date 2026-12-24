/**
 * SQLite schema and migration plan for the shared state store at
 * <git-common-dir>/branchdock/state.db.
 *
 * Conventions:
 * - All timestamps are ISO-8601 UTC strings.
 * - All paths are canonical absolute paths, except paths relative to the
 *   worktree (service directory, generated env file).
 * - Boolean columns are INTEGER 0/1.
 * - No table stores env file contents, env variable values, or secrets.
 */

export const STATE_DIRECTORY_NAME = 'branchdock';
export const STATE_DB_FILENAME = 'state.db';
export const LOCKS_DIRECTORY_NAME = 'locks';
export const LOGS_DIRECTORY_NAME = 'logs';
export const STATE_LOCK_FILENAME = 'state.lock';

export const STATE_SCHEMA_VERSION = 2;

/** Connection setup for node:sqlite. */
export const STATE_PRAGMAS = [
  'PRAGMA busy_timeout = 5000;',
  'PRAGMA journal_mode = WAL;',
  'PRAGMA synchronous = NORMAL;',
  'PRAGMA foreign_keys = ON;',
] as const;

/** Created before any versioned migration runs. */
export const MIGRATION_BOOTSTRAP_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
) STRICT;
`;

/**
 * Version 1: initial schema.
 * - worktrees: identity, preparation state, dependency decision, last error
 * - services: resolved service definitions (no env values)
 * - port_allocations: unique port reservations per repository
 * - processes: ownership records for detached service processes
 */
export const INITIAL_SCHEMA_SQL = `
CREATE TABLE worktrees (
  id TEXT PRIMARY KEY,
  canonical_path TEXT NOT NULL UNIQUE,
  common_dir TEXT NOT NULL,
  branch TEXT,
  head_sha TEXT,
  is_main INTEGER NOT NULL CHECK (is_main IN (0, 1)),
  is_bare INTEGER NOT NULL CHECK (is_bare IN (0, 1)),
  is_detached INTEGER NOT NULL CHECK (is_detached IN (0, 1)),
  reference_worktree_id TEXT,
  preparation_status TEXT NOT NULL DEFAULT 'discovered'
    CHECK (preparation_status IN ('discovered', 'preparing', 'ready', 'error', 'stale')),
  package_manager TEXT CHECK (package_manager IN ('npm', 'pnpm', 'yarn')),
  dependency_strategy TEXT
    CHECK (dependency_strategy IN ('symlink', 'cached-install', 'install')),
  dependency_rationale TEXT,
  dependency_fingerprint TEXT,
  node_modules_kind TEXT
    CHECK (node_modules_kind IN ('symlink', 'installed', 'pre-existing')),
  generated_env_file TEXT,
  prepared_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (reference_worktree_id) REFERENCES worktrees (id) ON DELETE SET NULL
) STRICT;

CREATE TABLE services (
  worktree_id TEXT NOT NULL,
  name TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  directory TEXT NOT NULL,
  command TEXT NOT NULL,
  range_key TEXT NOT NULL,
  port_variable TEXT NOT NULL,
  depends_on_json TEXT NOT NULL DEFAULT '[]',
  health_check_json TEXT,
  source TEXT NOT NULL CHECK (source IN ('config', 'package-json')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (worktree_id, name),
  FOREIGN KEY (worktree_id) REFERENCES worktrees (id) ON DELETE CASCADE
) STRICT;

CREATE TABLE port_allocations (
  worktree_id TEXT NOT NULL,
  service_name TEXT NOT NULL,
  port INTEGER NOT NULL CHECK (port BETWEEN 1024 AND 65535),
  range_key TEXT NOT NULL,
  allocated_at TEXT NOT NULL,
  PRIMARY KEY (worktree_id, service_name),
  UNIQUE (port),
  FOREIGN KEY (worktree_id) REFERENCES worktrees (id) ON DELETE CASCADE
) STRICT;

CREATE TABLE processes (
  worktree_id TEXT NOT NULL,
  service_name TEXT NOT NULL,
  pid INTEGER NOT NULL CHECK (pid > 0),
  pgid INTEGER,
  start_token TEXT NOT NULL,
  command_signature TEXT NOT NULL,
  command TEXT NOT NULL,
  directory TEXT NOT NULL,
  port INTEGER,
  log_file TEXT NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('starting', 'running', 'stopping', 'stopped', 'failed', 'unknown')),
  exit_code INTEGER,
  started_at TEXT NOT NULL,
  exited_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (worktree_id, service_name),
  FOREIGN KEY (worktree_id) REFERENCES worktrees (id) ON DELETE CASCADE
) STRICT;

CREATE INDEX processes_pid_idx ON processes (pid);
CREATE INDEX processes_status_idx ON processes (status);
CREATE INDEX port_allocations_port_idx ON port_allocations (port);

`;

export interface StateMigration {
  version: number;
  name: string;
  sql: string;
}

/**
 * Ordered migrations. The runner applies each entry with version greater than
 * the highest version in schema_migrations, inside one transaction per entry,
 * then inserts the version row. Never edit an applied migration: add a new one.
 */
export const STATE_MIGRATIONS: readonly StateMigration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: INITIAL_SCHEMA_SQL,
  },
  {
    version: 2,
    name: 'service_groups',
    sql: 'ALTER TABLE services ADD COLUMN group_name TEXT;',
  },
];

export interface WorktreeRow {
  id: string;
  canonical_path: string;
  common_dir: string;
  branch: string | null;
  head_sha: string | null;
  is_main: number;
  is_bare: number;
  is_detached: number;
  reference_worktree_id: string | null;
  preparation_status: 'discovered' | 'preparing' | 'ready' | 'error' | 'stale';
  package_manager: 'npm' | 'pnpm' | 'yarn' | null;
  dependency_strategy: 'symlink' | 'cached-install' | 'install' | null;
  dependency_rationale: string | null;
  dependency_fingerprint: string | null;
  node_modules_kind: 'symlink' | 'installed' | 'pre-existing' | null;
  generated_env_file: string | null;
  prepared_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface ServiceRow {
  worktree_id: string;
  name: string;
  group_name: string | null;
  ordinal: number;
  directory: string;
  command: string;
  range_key: string;
  port_variable: string;
  depends_on_json: string;
  health_check_json: string | null;
  source: 'config' | 'package-json';
  created_at: string;
  updated_at: string;
}

export interface PortAllocationRow {
  worktree_id: string;
  service_name: string;
  port: number;
  range_key: string;
  allocated_at: string;
}

export interface ProcessRow {
  worktree_id: string;
  service_name: string;
  pid: number;
  pgid: number | null;
  start_token: string;
  command_signature: string;
  command: string;
  directory: string;
  port: number | null;
  log_file: string;
  status: 'starting' | 'running' | 'stopping' | 'stopped' | 'failed' | 'unknown';
  exit_code: number | null;
  started_at: string;
  exited_at: string | null;
  updated_at: string;
}
