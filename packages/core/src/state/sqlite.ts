import { WorktreeManagerError } from '../errors.js';
import type { SqliteDriver, SqliteRunResult, SqliteStatement, SqliteValue } from './driver.js';
import type { StateMigration } from './schema.js';

interface NodeSqliteStatement {
  run(...params: SqliteValue[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: SqliteValue[]): Record<string, unknown> | undefined;
  all(...params: SqliteValue[]): Record<string, unknown>[];
}

interface NodeSqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): NodeSqliteStatement;
  close(): void;
}

interface NodeSqliteModule {
  DatabaseSync: new (location: string) => NodeSqliteDatabase;
}

export interface OpenDatabaseOptions {
  /** PRAGMAs applied at open. Defaults to the WAL setup from state/schema. */
  pragmas?: readonly string[];
}

async function loadNodeSqlite(): Promise<NodeSqliteModule> {
  // Use a variable specifier so bundlers (esbuild/tsup) do not rewrite
  // `node:sqlite` to `sqlite`, which is not a Node.js builtin name.
  const moduleName = 'node:sqlite';
  let module: unknown;
  try {
    module = await import(moduleName);
  } catch (error) {
    throw new WorktreeManagerError(
      'STATE_DRIVER_UNAVAILABLE',
      'The built-in node:sqlite module is not available. Use Node.js >= 22.13 (Node 24 LTS recommended) or VS Code >= 1.121.',
      { cause: error },
    );
  }
  const candidate = module as Partial<NodeSqliteModule>;
  if (typeof candidate.DatabaseSync !== 'function') {
    throw new WorktreeManagerError(
      'STATE_DRIVER_UNAVAILABLE',
      'The built-in node:sqlite module does not expose DatabaseSync in this runtime.',
    );
  }
  return candidate as NodeSqliteModule;
}

/**
 * Opens a node:sqlite database behind the synchronous SqliteDriver port.
 * No native addon is involved, so CLI, MCP, and the VS Code extension host
 * share the same driver and file format.
 */
export async function openNodeSqliteDriver(
  filePath: string,
  options: OpenDatabaseOptions = {},
): Promise<SqliteDriver> {
  const { DatabaseSync } = await loadNodeSqlite();
  const db = new DatabaseSync(filePath);

  for (const pragma of options.pragmas ?? []) {
    db.exec(pragma);
  }

  let transactionDepth = 0;

  const driver: SqliteDriver = {
    kind: 'node:sqlite',

    exec(sql: string): void {
      db.exec(sql);
    },

    prepare(sql: string): SqliteStatement {
      const statement = db.prepare(sql);
      return {
        run(...params: SqliteValue[]): SqliteRunResult {
          const result = statement.run(...params);
          return {
            changes: Number(result.changes),
            lastInsertRowid: result.lastInsertRowid,
          };
        },
        get<T = Record<string, unknown>>(...params: SqliteValue[]): T | undefined {
          return statement.get(...params) as T | undefined;
        },
        all<T = Record<string, unknown>>(...params: SqliteValue[]): T[] {
          return statement.all(...params) as T[];
        },
      };
    },

    transaction<T>(fn: () => T): T {
      const isOuter = transactionDepth === 0;
      const savepoint = `sp_${transactionDepth}`;
      db.exec(isOuter ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
      transactionDepth += 1;
      try {
        const result = fn();
        db.exec(isOuter ? 'COMMIT' : `RELEASE ${savepoint}`);
        return result;
      } catch (error) {
        if (isOuter) {
          db.exec('ROLLBACK');
        } else {
          db.exec(`ROLLBACK TO ${savepoint}`);
          db.exec(`RELEASE ${savepoint}`);
        }
        throw error;
      } finally {
        transactionDepth -= 1;
      }
    },

    close(): void {
      db.close();
    },
  };

  return driver;
}

/**
 * Applies pending migrations in order. Each migration runs in its own
 * transaction together with its schema_migrations row.
 */
export function migrate(
  driver: SqliteDriver,
  migrations: readonly StateMigration[],
  bootstrapSql: string,
  now: () => Date,
): void {
  driver.exec(bootstrapSql);
  const appliedRows = driver
    .prepare('SELECT version FROM schema_migrations ORDER BY version')
    .all<{ version: number }>();
  const applied = new Set(appliedRows.map((row) => row.version));

  for (const migration of migrations) {
    if (applied.has(migration.version)) {
      continue;
    }
    driver.transaction(() => {
      driver.exec(migration.sql);
      driver
        .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, now().toISOString());
    });
  }
}
