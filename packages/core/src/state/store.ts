import type { HealthCheckDefinition } from '../configuration/schema.js';
import type { PackageManager, ResolvedDependencyStrategy } from '../dependencies/types.js';
import { WorktreeManagerError } from '../errors.js';
import type { PortAllocation } from '../ports/types.js';
import type { ManagedProcessRecord, ServiceRuntimeStatus } from '../processes/types.js';
import type { PreparedService, PreparationStatus, Worktree } from '../worktree/types.js';
import type { SqliteDriver } from './driver.js';
import type { ProcessRow, ServiceRow, WorktreeRow } from './schema.js';

export interface StoredService extends PreparedService {
  ordinal: number;
}

export interface ReadyWorktreeData {
  packageManager: PackageManager;
  dependencyStrategy: ResolvedDependencyStrategy;
  dependencyRationale: string;
  dependencyFingerprint: string;
  nodeModulesKind: 'symlink' | 'installed' | 'pre-existing';
  generatedEnvFile: string;
  preparedAt: string;
}

function parseJson<T>(raw: string | null, fallback: T, label: string): T {
  if (raw === null) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    throw new WorktreeManagerError('STATE_ERROR', `Corrupt ${label} value in state.db.`, { cause: error });
  }
}

export class StateStore {
  constructor(
    private readonly driver: SqliteDriver,
    private readonly now: () => Date,
  ) {}

  private nowIso(): string {
    return this.now().toISOString();
  }

  // ---------------------------------------------------------------- worktrees

  upsertWorktree(worktree: Worktree): void {
    const now = this.nowIso();
    this.driver
      .prepare(
        `INSERT INTO worktrees (
           id, canonical_path, common_dir, branch, head_sha, is_main, is_bare, is_detached,
           reference_worktree_id, preparation_status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'discovered', ?, ?)
         ON CONFLICT (canonical_path) DO UPDATE SET
           common_dir = excluded.common_dir,
           branch = excluded.branch,
           head_sha = excluded.head_sha,
           is_main = excluded.is_main,
           is_bare = excluded.is_bare,
           is_detached = excluded.is_detached,
           updated_at = excluded.updated_at`,
      )
      .run(
        worktree.id,
        worktree.path,
        worktree.commonDir,
        worktree.branch,
        worktree.head,
        worktree.isMain ? 1 : 0,
        worktree.isBare ? 1 : 0,
        worktree.isDetached ? 1 : 0,
        worktree.referenceWorktreeId,
        now,
        now,
      );
  }

  updateReferenceWorktree(worktreeId: string, referenceWorktreeId: string | null): void {
    this.driver
      .prepare('UPDATE worktrees SET reference_worktree_id = ?, updated_at = ? WHERE id = ?')
      .run(referenceWorktreeId, this.nowIso(), worktreeId);
  }

  getWorktreeById(id: string): WorktreeRow | null {
    return this.driver.prepare('SELECT * FROM worktrees WHERE id = ?').get<WorktreeRow>(id) ?? null;
  }

  getWorktreeByPath(canonicalPath: string): WorktreeRow | null {
    return (
      this.driver
        .prepare('SELECT * FROM worktrees WHERE canonical_path = ?')
        .get<WorktreeRow>(canonicalPath) ?? null
    );
  }

  listWorktrees(): WorktreeRow[] {
    return this.driver.prepare('SELECT * FROM worktrees ORDER BY is_main DESC, canonical_path ASC').all<WorktreeRow>();
  }

  setPreparing(worktreeId: string): void {
    this.driver
      .prepare(
        "UPDATE worktrees SET preparation_status = 'preparing', last_error = NULL, updated_at = ? WHERE id = ?",
      )
      .run(this.nowIso(), worktreeId);
  }

  setReady(worktreeId: string, data: ReadyWorktreeData): void {
    this.driver
      .prepare(
        `UPDATE worktrees SET
           preparation_status = 'ready',
           package_manager = ?,
           dependency_strategy = ?,
           dependency_rationale = ?,
           dependency_fingerprint = ?,
           node_modules_kind = ?,
           generated_env_file = ?,
           prepared_at = ?,
           last_error = NULL,
           updated_at = ?
         WHERE id = ?`,
      )
      .run(
        data.packageManager,
        data.dependencyStrategy,
        data.dependencyRationale,
        data.dependencyFingerprint,
        data.nodeModulesKind,
        data.generatedEnvFile,
        data.preparedAt,
        data.preparedAt,
        worktreeId,
      );
  }

  setError(worktreeId: string, message: string): void {
    const safeMessage = message.length > 1000 ? `${message.slice(0, 1000)}...` : message;
    this.driver
      .prepare("UPDATE worktrees SET preparation_status = 'error', last_error = ?, updated_at = ? WHERE id = ?")
      .run(safeMessage, this.nowIso(), worktreeId);
  }

  setPreparationStatus(worktreeId: string, status: PreparationStatus): void {
    this.driver
      .prepare('UPDATE worktrees SET preparation_status = ?, updated_at = ? WHERE id = ?')
      .run(status, this.nowIso(), worktreeId);
  }

  deleteWorktree(worktreeId: string): void {
    this.driver.prepare('DELETE FROM worktrees WHERE id = ?').run(worktreeId);
  }

  // ----------------------------------------------------------------- services

  replaceServices(worktreeId: string, services: readonly StoredService[]): void {
    const now = this.nowIso();
    this.driver.transaction(() => {
      this.driver.prepare('DELETE FROM services WHERE worktree_id = ?').run(worktreeId);
      const insert = this.driver.prepare(
        `INSERT INTO services (
           worktree_id, name, group_name, ordinal, directory, command, range_key, port_variable,
           depends_on_json, health_check_json, source, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const service of services) {
        insert.run(
          worktreeId,
          service.name,
          service.group ?? null,
          service.ordinal,
          service.directory,
          service.command,
          service.rangeKey,
          service.portVariable,
          JSON.stringify(service.dependsOn),
          service.healthCheck === null ? null : JSON.stringify(service.healthCheck),
          service.source,
          now,
          now,
        );
      }
    });
  }

  listServices(worktreeId: string): StoredService[] {
    const rows = this.driver
      .prepare('SELECT * FROM services WHERE worktree_id = ? ORDER BY ordinal ASC, name ASC')
      .all<ServiceRow>(worktreeId);
    return rows.map((row) => ({
      name: row.name,
      ...(row.group_name === null ? {} : { group: row.group_name }),
      ordinal: row.ordinal,
      directory: row.directory,
      command: row.command,
      rangeKey: row.range_key,
      portVariable: row.port_variable,
      dependsOn: parseJson<string[]>(row.depends_on_json, [], `services.depends_on_json (${row.name})`),
      healthCheck: parseJson<HealthCheckDefinition | null>(
        row.health_check_json,
        null,
        `services.health_check_json (${row.name})`,
      ),
      source: row.source,
      port: null,
    }));
  }

  // -------------------------------------------------------------------- ports

  listPortAllocations(worktreeId?: string): PortAllocation[] {
    const rows =
      worktreeId === undefined
        ? this.driver.prepare('SELECT * FROM port_allocations ORDER BY port ASC').all<PortAllocationRowLike>()
        : this.driver
            .prepare('SELECT * FROM port_allocations WHERE worktree_id = ? ORDER BY port ASC')
            .all<PortAllocationRowLike>(worktreeId);
    return rows.map((row) => ({
      worktreeId: row.worktree_id,
      serviceName: row.service_name,
      port: row.port,
      rangeKey: row.range_key,
      allocatedAt: row.allocated_at,
    }));
  }

  insertPortAllocation(allocation: PortAllocation): void {
    this.driver
      .prepare(
        'INSERT INTO port_allocations (worktree_id, service_name, port, range_key, allocated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        allocation.worktreeId,
        allocation.serviceName,
        allocation.port,
        allocation.rangeKey,
        allocation.allocatedAt,
      );
  }

  deletePortAllocation(worktreeId: string, serviceName: string): void {
    this.driver
      .prepare('DELETE FROM port_allocations WHERE worktree_id = ? AND service_name = ?')
      .run(worktreeId, serviceName);
  }

  // ----------------------------------------------------------------- processes

  getProcess(worktreeId: string, serviceName: string): ManagedProcessRecord | null {
    const row =
      this.driver
        .prepare('SELECT * FROM processes WHERE worktree_id = ? AND service_name = ?')
        .get<ProcessRow>(worktreeId, serviceName) ?? null;
    return row === null ? null : processRowToRecord(row);
  }

  listProcesses(worktreeId: string): ManagedProcessRecord[] {
    return this.driver
      .prepare('SELECT * FROM processes WHERE worktree_id = ? ORDER BY service_name ASC')
      .all<ProcessRow>(worktreeId)
      .map(processRowToRecord);
  }

  listAllProcesses(): ManagedProcessRecord[] {
    return this.driver
      .prepare('SELECT * FROM processes ORDER BY worktree_id ASC, service_name ASC')
      .all<ProcessRow>()
      .map(processRowToRecord);
  }

  upsertProcess(record: ManagedProcessRecord): void {
    this.driver
      .prepare(
        `INSERT INTO processes (
           worktree_id, service_name, pid, pgid, start_token, command_signature, command, directory,
           port, log_file, status, exit_code, started_at, exited_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (worktree_id, service_name) DO UPDATE SET
           pid = excluded.pid,
           pgid = excluded.pgid,
           start_token = excluded.start_token,
           command_signature = excluded.command_signature,
           command = excluded.command,
           directory = excluded.directory,
           port = excluded.port,
           log_file = excluded.log_file,
           status = excluded.status,
           exit_code = excluded.exit_code,
           started_at = excluded.started_at,
           exited_at = excluded.exited_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        record.worktreeId,
        record.serviceName,
        record.pid,
        record.pgid,
        record.startToken,
        record.commandSignature,
        record.command,
        record.directory,
        record.port,
        record.logFile,
        record.status,
        record.exitCode,
        record.startedAt,
        record.exitedAt,
        this.nowIso(),
      );
  }

  updateProcessStatus(
    worktreeId: string,
    serviceName: string,
    status: ServiceRuntimeStatus,
    patch: { exitCode?: number | null; exitedAt?: string | null } = {},
  ): void {
    const sets = ['status = ?', 'updated_at = ?'];
    const params: (string | number | null)[] = [status, this.nowIso()];
    if (patch.exitCode !== undefined) {
      sets.push('exit_code = ?');
      params.push(patch.exitCode);
    }
    if (patch.exitedAt !== undefined) {
      sets.push('exited_at = ?');
      params.push(patch.exitedAt);
    }
    params.push(worktreeId, serviceName);
    this.driver
      .prepare(`UPDATE processes SET ${sets.join(', ')} WHERE worktree_id = ? AND service_name = ?`)
      .run(...params);
  }

  deleteProcess(worktreeId: string, serviceName: string): void {
    this.driver
      .prepare('DELETE FROM processes WHERE worktree_id = ? AND service_name = ?')
      .run(worktreeId, serviceName);
  }
}

interface PortAllocationRowLike {
  worktree_id: string;
  service_name: string;
  port: number;
  range_key: string;
  allocated_at: string;
}

function processRowToRecord(row: ProcessRow): ManagedProcessRecord {
  return {
    worktreeId: row.worktree_id,
    serviceName: row.service_name,
    pid: row.pid,
    pgid: row.pgid,
    startToken: row.start_token,
    commandSignature: row.command_signature,
    command: row.command,
    directory: row.directory,
    port: row.port,
    logFile: row.log_file,
    status: row.status,
    exitCode: row.exit_code,
    startedAt: row.started_at,
    exitedAt: row.exited_at,
  };
}

export function rowToWorktree(row: WorktreeRow): Worktree {
  return {
    id: row.id,
    path: row.canonical_path,
    commonDir: row.common_dir,
    branch: row.branch,
    head: row.head_sha,
    isMain: row.is_main === 1,
    isBare: row.is_bare === 1,
    isDetached: row.is_detached === 1,
    isPrunable: false,
    referenceWorktreeId: row.reference_worktree_id,
  };
}
