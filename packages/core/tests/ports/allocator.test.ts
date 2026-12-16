import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { WorktreeManagerError } from '../../src/errors.js';
import { findAvailablePort, isPortBindable, synchronizePorts } from '../../src/ports/allocator.js';
import { openNodeSqliteDriver } from '../../src/state/sqlite.js';
import { migrate } from '../../src/state/sqlite.js';
import {
  MIGRATION_BOOTSTRAP_SQL,
  STATE_MIGRATIONS,
} from '../../src/state/schema.js';
import { StateStore } from '../../src/state/store.js';
import type { Worktree } from '../../src/worktree/types.js';

const now = (): Date => new Date('2026-12-16T10:00:00.000Z');

async function createStore(): Promise<StateStore> {
  const driver = await openNodeSqliteDriver(':memory:', {
    pragmas: ['PRAGMA foreign_keys = ON;'],
  });
  migrate(driver, STATE_MIGRATIONS, MIGRATION_BOOTSTRAP_SQL, now);
  return new StateStore(driver, now);
}

function worktree(id: string, worktreePath: string): Worktree {
  return {
    id,
    path: worktreePath,
    commonDir: '/repo/.git',
    branch: 'main',
    head: 'abc',
    isMain: false,
    isBare: false,
    isDetached: false,
    isPrunable: false,
    referenceWorktreeId: null,
  };
}

describe('findAvailablePort', () => {
  it('picks the lowest unreserved port', async () => {
    const port = await findAvailablePort({
      range: [5000, 5003],
      reserved: new Set([5000, 5002]),
      isBindable: async () => true,
    });
    expect(port).toBe(5001);
  });

  it('skips ports that fail the bind check', async () => {
    const port = await findAvailablePort({
      range: [5000, 5003],
      reserved: new Set([5000]),
      isBindable: async (candidate) => candidate !== 5001,
    });
    expect(port).toBe(5002);
  });

  it('skips excluded ports used during conflict recovery', async () => {
    const port = await findAvailablePort({
      range: [5000, 5003],
      reserved: new Set([5000]),
      exclude: new Set([5001]),
      isBindable: async () => true,
    });
    expect(port).toBe(5002);
  });

  it('throws PORT_RANGE_EXHAUSTED when no port is free', async () => {
    try {
      await findAvailablePort({
        range: [5000, 5001],
        reserved: new Set<number>(),
        isBindable: async () => false,
        rangeKey: 'frontend',
      });
      expect.unreachable('should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(WorktreeManagerError);
      const managerError = error as WorktreeManagerError;
      expect(managerError.code).toBe('PORT_RANGE_EXHAUSTED');
      expect(managerError.details).toMatchObject({ rangeKey: 'frontend', rangeStart: 5000, rangeEnd: 5001 });
    }
  });

  it('honours an already-aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      findAvailablePort({
        range: [5000, 5010],
        reserved: new Set(),
        isBindable: async () => true,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: 'OPERATION_ABORTED' });
  });
});

describe('isPortBindable', () => {
  it('returns false while a server listens and true after it closes', async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    expect(port).toBeGreaterThan(0);

    await expect(isPortBindable(port)).resolves.toBe(false);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await expect(isPortBindable(port)).resolves.toBe(true);
  });
});

describe('synchronizePorts', () => {
  const ranges = {
    frontend: [6000, 6009] as [number, number],
    backend: [7000, 7009] as [number, number],
    default: [8000, 8009] as [number, number],
  };

  it('allocates incremental ports and keeps existing reservations', async () => {
    const store = await createStore();
    store.upsertWorktree(worktree('wt_a', '/code/a'));
    const requests = [
      { serviceName: 'frontend', rangeKey: 'frontend' },
      { serviceName: 'backend', rangeKey: 'backend' },
    ];
    const first = await synchronizePorts({
      store,
      worktreeId: 'wt_a',
      ranges,
      services: requests,
      isBindable: async () => true,
      now,
    });
    expect(first.map((allocation) => allocation.port)).toEqual([6000, 7000]);

    const second = await synchronizePorts({
      store,
      worktreeId: 'wt_a',
      ranges,
      services: requests,
      isBindable: async () => true,
      now: () => new Date('2026-12-16T11:00:00.000Z'),
    });
    expect(second).toEqual(first);
    expect(store.listPortAllocations('wt_a')).toHaveLength(2);
  });

  it('gives different worktrees different ports and releases removed services', async () => {
    const store = await createStore();
    store.upsertWorktree(worktree('wt_a', '/code/a'));
    store.upsertWorktree(worktree('wt_b', '/code/b'));
    const requests = [{ serviceName: 'frontend', rangeKey: 'frontend' }];

    const a = await synchronizePorts({
      store,
      worktreeId: 'wt_a',
      ranges,
      services: [...requests, { serviceName: 'backend', rangeKey: 'backend' }],
      isBindable: async () => true,
      now,
    });
    const b = await synchronizePorts({
      store,
      worktreeId: 'wt_b',
      ranges,
      services: requests,
      isBindable: async () => true,
      now,
    });
    expect(a.map((allocation) => allocation.port)).toEqual([6000, 7000]);
    expect(b.map((allocation) => allocation.port)).toEqual([6001]);

    const released: string[] = [];
    const kept = await synchronizePorts({
      store,
      worktreeId: 'wt_a',
      ranges,
      services: requests,
      isBindable: async () => true,
      now,
      onReleased: (allocation) => released.push(`${allocation.serviceName}:${allocation.port}`),
    });
    expect(released).toEqual(['backend:7000']);
    expect(kept.map((allocation) => allocation.port)).toEqual([6000]);
    expect(store.listPortAllocations('wt_a').map((allocation) => allocation.serviceName)).toEqual([
      'frontend',
    ]);
  });

  it('reallocates when a service moves to another range and skips bind conflicts', async () => {
    const store = await createStore();
    store.upsertWorktree(worktree('wt_a', '/code/a'));
    await synchronizePorts({
      store,
      worktreeId: 'wt_a',
      ranges,
      services: [{ serviceName: 'web', rangeKey: 'frontend' }],
      isBindable: async () => true,
      now,
    });

    const moved = await synchronizePorts({
      store,
      worktreeId: 'wt_a',
      ranges,
      services: [{ serviceName: 'web', rangeKey: 'backend' }],
      isBindable: async (port) => port !== 7000,
      now,
    });
    expect(moved.map((allocation) => allocation.port)).toEqual([7001]);
    expect(moved[0]?.rangeKey).toBe('backend');
  });

  it('falls back through the default range and throws for unknown range keys', async () => {
    const store = await createStore();
    store.upsertWorktree(worktree('wt_a', '/code/a'));
    const allocated = await synchronizePorts({
      store,
      worktreeId: 'wt_a',
      ranges,
      services: [{ serviceName: 'worker', rangeKey: 'default' }],
      isBindable: async () => true,
      now,
    });
    expect(allocated[0]?.port).toBe(8000);

    await expect(
      synchronizePorts({
        store,
        worktreeId: 'wt_a',
        ranges,
        services: [{ serviceName: 'worker', rangeKey: 'missing' }],
        isBindable: async () => true,
        now,
      }),
    ).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
  });
});
