/**
 * Synchronous SQLite port. The adapter uses node:sqlite (built into Node.js
 * >= 22.13 and Electron >= 37.2.3, with WAL support). The interface keeps
 * SQLite access out of the other modules and allows a test double.
 */
export type SqliteValue = string | number | bigint | null | Uint8Array;

export interface SqliteRunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface SqliteStatement {
  run(...params: SqliteValue[]): SqliteRunResult;
  get<T = Record<string, unknown>>(...params: SqliteValue[]): T | undefined;
  all<T = Record<string, unknown>>(...params: SqliteValue[]): T[];
}

export interface SqliteDriver {
  readonly kind: 'node:sqlite';
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  /** Runs fn inside a transaction (nested calls use savepoints). */
  transaction<T>(fn: () => T): T;
  close(): void;
}
