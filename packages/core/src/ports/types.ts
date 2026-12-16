import type { WorktreeId } from '../worktree/types.js';

export interface PortAllocation {
  worktreeId: WorktreeId;
  serviceName: string;
  port: number;
  /** Key in ports.ranges that supplied the port range. */
  rangeKey: string;
  allocatedAt: string;
}

/**
 * Recorded when a service fails to bind its port (EADDRINUSE) and the engine
 * assigns a new port.
 */
export interface PortReassignment {
  worktreeId: WorktreeId;
  serviceName: string;
  previousPort: number;
  newPort: number;
  /** 1-based recovery attempt. */
  attempt: number;
}
