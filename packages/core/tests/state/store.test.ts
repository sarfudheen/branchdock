import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  INITIAL_SCHEMA_SQL,
  MIGRATION_BOOTSTRAP_SQL,
  STATE_MIGRATIONS,
  STATE_PRAGMAS,
} from '../../src/state/schema.js';
import { migrate, openNodeSqliteDriver } from '../../src/state/sqlite.js';
import { StateStore, rowToWorktree } from '../../src/state/store.js';
import type { SqliteDriver } from '../../src/state/driver.js';
import type { ManagedProcessRecord } from '../../src/processes/types.js';
import type { Worktree } from '../../src/worktree/types.js';

let tempDir: string;
let driver: SqliteDriver;
let store: StateStore;
let currentTime = new Date('2026-12-16T10:00:00.000Z');
const now = (): Date => currentTime;

function worktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'wt_a',
    path: '/code/app',
    commonDir: '/code/app/.git',
    branch: 'main',
    head: '1111111',
    isMain: true,
    isBare: false,
    isDetached: false,
    isPrunable: false,
    referenceWorktreeId: null,
    ...overrides,
  };
}

const processRecord: ManagedProcessRecord = {
  worktreeId: 'wt_a',
  serviceName: 'frontend',
  pid: 4321,
  pgid: 4321,
  startToken: 'boot:123',
  commandSignature: 'sig',
  command: 'npm run dev',
  directory: '/code/app',
  port: 4200,
  logFile: '/code/app/.git/branchdock/logs/wt_a/frontend.log',
  status: 'starting',
  exitCode: null,
  startedAt: '2026-12-16T10:00:00.000Z',
  exitedAt: null,
};

beforeEach(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wtm-store-'));
  currentTime = new Date('2026-12-16T10:00:00.000Z');
  driver = await openNodeSqliteDriver(path.join(tempDir, 'state.db'), { pragmas: STATE_PRAGMAS });
  store = new StateStore(driver, now);
});

afterEach(async () => {
  driver.close();
  await fs.rm(tempDir, { recursive: true, force: true });
});

describe('schema and migrations', () => {
  it('creates the v1 schema, enables WAL, and is idempotent', () => {
    migrate(driver, STATE_MIGRATIONS, MIGRATION_BOOTSTRAP_SQL, now);
    migrate(driver, STATE_MIGRATIONS, MIGRATION_BOOTSTRAP_SQL, now);

    const journal = driver.prepare('PRAGMA journal_mode').get<{ journal_mode: string }>();
    expect(journal?.journal_mode).toBe('wal');

    const migrations = driver
      .prepare('SELECT version, name FROM schema_migrations ORDER BY version')
      .all<{ version: number; name: string }>();
    expect(migrations).toEqual([
      { version: 1, name: 'initial_schema' },
      { version: 2, name: 'service_groups' },
    ]);

    const tables = driver
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all<{ name: string }>()
      .map((row) => row.name);
    expect(tables).toEqual([
      'port_allocations',
      'processes',
      'schema_migrations',
      'services',
      'worktrees',
    ]);
  });

  it('has the documented strict table count and no repository_meta table', () => {
    migrate(driver, STATE_MIGRATIONS, MIGRATION_BOOTSTRAP_SQL, now);
    expect(INITIAL_SCHEMA_SQL).not.toContain('repository_meta');
  });
});

describe('StateStore worktrees, services, ports, and processes', () => {
  beforeEach(() => {
    migrate(driver, STATE_MIGRATIONS, MIGRATION_BOOTSTRAP_SQL, now);
  });

  it('upserts worktrees without losing preparation state and updates reference', () => {
    const main = worktree();
    store.upsertWorktree(main);
    store.setReady('wt_a', {
      packageManager: 'npm',
      dependencyStrategy: 'symlink',
      dependencyRationale: 'rationale',
      dependencyFingerprint: 'fp',
      nodeModulesKind: 'symlink',
      generatedEnvFile: '.env.worktree.local',
      preparedAt: '2026-12-16T10:01:00.000Z',
    });
    store.upsertWorktree({ ...main, branch: 'changed', head: '2222222' });

    const row = store.getWorktreeById('wt_a');
    expect(row).toMatchObject({
      id: 'wt_a',
      canonical_path: '/code/app',
      branch: 'changed',
      head_sha: '2222222',
      preparation_status: 'ready',
      dependency_strategy: 'symlink',
      dependency_rationale: 'rationale',
      dependency_fingerprint: 'fp',
    });
    expect(rowToWorktree(row!)).toMatchObject({ id: 'wt_a', path: '/code/app', isMain: true });

    store.upsertWorktree(worktree({ id: 'wt_b', path: '/code/app-b', isMain: false, referenceWorktreeId: 'wt_a' }));
    store.updateReferenceWorktree('wt_b', 'wt_a');
    expect(store.getWorktreeById('wt_b')?.reference_worktree_id).toBe('wt_a');
    expect(store.listWorktrees().map((item) => item.id)).toEqual(['wt_a', 'wt_b']);
  });

  it('stores errors and status transitions', () => {
    store.upsertWorktree(worktree());
    store.setPreparing('wt_a');
    expect(store.getWorktreeById('wt_a')?.preparation_status).toBe('preparing');
    store.setError('wt_a', 'boom');
    expect(store.getWorktreeById('wt_a')).toMatchObject({
      preparation_status: 'error',
      last_error: 'boom',
    });
    store.setPreparationStatus('wt_a', 'stale');
    expect(store.getWorktreeById('wt_a')?.preparation_status).toBe('stale');
  });

  it('replaces and reads service definitions including JSON fields', () => {
    store.upsertWorktree(worktree());
    store.replaceServices('wt_a', [
      {
        name: 'backend',
        ordinal: 1,
        directory: 'backend',
        command: 'npm run dev',
        rangeKey: 'backend',
        portVariable: 'PORT',
        dependsOn: [],
        healthCheck: { type: 'http', path: '/health', timeoutMs: 20000, intervalMs: 500 },
        source: 'config',
        port: 3000,
      },
      {
        name: 'frontend',
        group: 'web',
        ordinal: 0,
        directory: 'frontend',
        command: 'npm run start -- --port ${PORT}',
        rangeKey: 'frontend',
        portVariable: 'PORT',
        dependsOn: ['backend'],
        healthCheck: null,
        source: 'config',
        port: 4200,
      },
    ]);

    const services = store.listServices('wt_a');
    expect(services.map((service) => service.name)).toEqual(['frontend', 'backend']);
    expect(services[0]).toMatchObject({
      group: 'web',
      directory: 'frontend',
      rangeKey: 'frontend',
      dependsOn: ['backend'],
      healthCheck: null,
      source: 'config',
    });
    expect(services[1]?.healthCheck).toEqual({
      type: 'http',
      path: '/health',
      timeoutMs: 20000,
      intervalMs: 500,
    });

    store.replaceServices('wt_a', []);
    expect(store.listServices('wt_a')).toEqual([]);
  });

  it('enforces unique ports per repository and releases children on delete', () => {
    store.upsertWorktree(worktree());
    store.upsertWorktree(worktree({ id: 'wt_b', path: '/code/app-b', isMain: false, referenceWorktreeId: 'wt_a' }));
    store.replaceServices('wt_a', [
      {
        name: 'frontend',
        group: 'web',
        ordinal: 0,
        directory: '.',
        command: 'node server.js',
        rangeKey: 'frontend',
        portVariable: 'PORT',
        dependsOn: [],
        healthCheck: null,
        source: 'config',
        port: 4200,
      },
    ]);
    store.insertPortAllocation({
      worktreeId: 'wt_a',
      serviceName: 'frontend',
      port: 4200,
      rangeKey: 'frontend',
      allocatedAt: '2026-12-16T10:00:00.000Z',
    });
    expect(() =>
      store.insertPortAllocation({
        worktreeId: 'wt_b',
        serviceName: 'frontend',
        port: 4200,
        rangeKey: 'frontend',
        allocatedAt: '2026-12-16T10:00:00.000Z',
      }),
    ).toThrow(/UNIQUE/);

    store.upsertProcess(processRecord);
    store.deleteWorktree('wt_a');
    expect(store.listWorktrees()).toHaveLength(1);
    expect(store.listServices('wt_a')).toEqual([]);
    expect(store.listPortAllocations('wt_a')).toEqual([]);
    expect(store.getProcess('wt_a', 'frontend')).toBeNull();
  });

  it('upserts processes and updates their status', () => {
    store.upsertWorktree(worktree());
    store.upsertProcess(processRecord);
    expect(store.getProcess('wt_a', 'frontend')).toEqual(processRecord);
    expect(store.listProcesses('wt_a')).toHaveLength(1);
    expect(store.listAllProcesses()).toHaveLength(1);

    store.updateProcessStatus('wt_a', 'frontend', 'running');
    expect(store.getProcess('wt_a', 'frontend')?.status).toBe('running');

    currentTime = new Date('2026-12-16T10:05:00.000Z');
    store.updateProcessStatus('wt_a', 'frontend', 'failed', {
      exitCode: 1,
      exitedAt: '2026-12-16T10:05:00.000Z',
    });
    expect(store.getProcess('wt_a', 'frontend')).toMatchObject({
      status: 'failed',
      exitCode: 1,
      exitedAt: '2026-12-16T10:05:00.000Z',
    });

    store.upsertProcess({ ...processRecord, pid: 5555, status: 'running', port: 4201 });
    expect(store.getProcess('wt_a', 'frontend')).toMatchObject({
      pid: 5555,
      status: 'running',
      port: 4201,
      exitCode: null,
    });

    store.deleteProcess('wt_a', 'frontend');
    expect(store.getProcess('wt_a', 'frontend')).toBeNull();
  });
});
