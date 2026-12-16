import type { EngineErrorCode } from '../errors.js';
import type { PortAllocation, PortReassignment } from '../ports/types.js';
import type { Worktree, WorktreeId } from '../worktree/types.js';

export type PrepareStep =
  | 'worktree'
  | 'config'
  | 'dependencies'
  | 'environment'
  | 'ports'
  | 'services';

export type HealthCheckMechanism = 'http' | 'tcp' | 'stdout' | 'process';

/**
 * In-process events. Payloads contain identifiers, paths, ports, and state
 * names only. They never contain env values, secrets, or command env maps.
 * Events are not persisted and are not delivered across processes.
 */
export interface EngineEventMap {
  'worktree:discovered': { worktree: Worktree };
  'worktree:prepared': {
    worktreeId: WorktreeId;
    path: string;
    packageManager: string;
    dependencyStrategy: string;
    ports: PortAllocation[];
  };
  'worktree:stale': {
    worktreeId: WorktreeId;
    path: string;
    reason: 'removed' | 'missing-directory' | 'prunable' | 'not-registered';
  };
  'worktree:cleaned': {
    worktreeId: WorktreeId;
    path: string;
    stoppedServices: string[];
    releasedPorts: number[];
  };
  'dependency:prepared': {
    worktreeId: WorktreeId;
    strategy: string;
    status: 'linked' | 'installed' | 'already-satisfied';
    rationale: string;
  };
  'environment:prepared': {
    worktreeId: WorktreeId;
    copiedFiles: string[];
    generatedEnvFile: string;
  };
  'port:allocated': PortAllocation;
  'port:released': { worktreeId: WorktreeId; serviceName: string; port: number };
  'port:reassigned': PortReassignment;
  'service:starting': {
    worktreeId: WorktreeId;
    serviceName: string;
    port: number | null;
  };
  'service:started': {
    worktreeId: WorktreeId;
    serviceName: string;
    pid: number;
    port: number | null;
    urls: string[];
  };
  'service:ready': {
    worktreeId: WorktreeId;
    serviceName: string;
    checkedBy: HealthCheckMechanism;
  };
  'service:failed': {
    worktreeId: WorktreeId;
    serviceName: string;
    code: EngineErrorCode;
    message: string;
  };
  'service:stopped': {
    worktreeId: WorktreeId;
    serviceName: string;
    pid: number;
    exitCode: number | null;
  };
  'service:exited': {
    worktreeId: WorktreeId;
    serviceName: string;
    pid: number;
    exitCode: number | null;
    signal: string | null;
  };
  'prepare:progress': {
    worktreeId: WorktreeId;
    step: PrepareStep;
    status: 'started' | 'done' | 'skipped' | 'failed';
    message?: string;
  };
}

export type EngineEventName = keyof EngineEventMap;

export interface EngineEventBus {
  /** Returns an unsubscribe function. */
  on<K extends EngineEventName>(event: K, handler: (payload: EngineEventMap[K]) => void): () => void;
  once<K extends EngineEventName>(
    event: K,
    handler: (payload: EngineEventMap[K]) => void,
  ): () => void;
  off<K extends EngineEventName>(event: K, handler: (payload: EngineEventMap[K]) => void): void;
  emit<K extends EngineEventName>(event: K, payload: EngineEventMap[K]): void;
}
