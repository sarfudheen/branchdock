import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isPortBindable } from '../../src/ports/allocator.js';
import { isPidAlive } from '../../src/processes/ownership.js';
import {
  createMainNodeModules,
  createTestEngine,
  createTestRepo,
  findFreePortBlock,
  waitFor,
  writeCommitConfig,
  type TestRepo,
} from './fixtures.js';

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) {
      await cleanup().catch(() => undefined);
    }
  }
});

function trackRepo(repo: TestRepo): TestRepo {
  cleanups.push(() => repo.dispose());
  return repo;
}

describe('integration: cleanStaleWorktrees', () => {
  it('stops managed processes, frees ports, and removes state for a deleted worktree', async () => {
    const base = await findFreePortBlock(30);
    const repo = trackRepo(await createTestRepo());
    const serviceCommand =
      process.platform === 'win32' ? 'node detached-cwd.mjs' : 'node server.mjs';
    if (process.platform === 'win32') {
      await repo.writeFile(
        'detached-cwd.mjs',
        [
          "import os from 'node:os';",
          "import path from 'node:path';",
          "import { pathToFileURL } from 'node:url';",
          "const target = path.resolve('server.mjs');",
          'process.chdir(os.tmpdir());',
          'await import(pathToFileURL(target).href);',
          '',
        ].join('\n'),
      );
    }
    await writeCommitConfig(repo, {
      dependencyStrategy: 'symlink',
      ports: {
        strategy: 'incremental',
        ranges: {
          backend: [base, base + 9],
          frontend: [base + 10, base + 19],
        },
      },
      services: [
        {
          name: 'frontend',
          directory: '.',
          command: serviceCommand,
          portVariable: 'VITE_PORT',
          dependsOn: ['backend'],
          healthCheck: { type: 'http', path: '/', intervalMs: 100, timeoutMs: 8000 },
        },
        {
          name: 'backend',
          directory: '.',
          command: serviceCommand,
          portVariable: 'API_PORT',
          healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 8000 },
        },
      ],
    });
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-cleanup');
    const engine = createTestEngine();

    const started = await engine.prepareAndStart(agent);
    expect(started.ready).toBe(true);
    const worktreeId = started.preparation.worktree.id;
    const ports = started.services.map((service) => service.port).filter((port): port is number => port !== null);
    const pids = started.services.map((service) => service.pid).filter((pid): pid is number => pid !== null);
    expect(ports.sort()).toEqual([base, base + 10]);
    expect(pids).toHaveLength(2);

    // Remove the worktree while its services are still running.
    await repo.git(['worktree', 'remove', '--force', agent]);
    await expect(fs.access(agent)).rejects.toThrow();

    const result = await engine.cleanStaleWorktrees(repo.mainPath);
    expect(result.errors).toEqual([]);
    expect(result.removed).toHaveLength(1);
    const removed = result.removed[0]!;
    expect(removed.worktreeId).toBe(worktreeId);
    expect(removed.path).toBe(agent);
    expect([...removed.stoppedServices].sort()).toEqual(['backend', 'frontend']);
    expect([...removed.releasedPorts].sort((a, b) => a - b)).toEqual([base, base + 10]);
    expect(result.stoppedProcesses.map((entry) => entry.serviceName).sort()).toEqual([
      'backend',
      'frontend',
    ]);
    expect([...result.releasedPorts].sort((a, b) => a - b)).toEqual([base, base + 10]);

    for (const pid of pids) {
      await waitFor(() => !isPidAlive(pid), 3000);
    }
    for (const port of ports) {
      await waitFor(() => isPortBindable(port), 3000);
    }

    const logDir = path.join(repo.mainPath, '.git', 'branchdock', 'logs', worktreeId);
    await expect(fs.access(logDir)).rejects.toThrow();

    const discovered = await engine.discoverWorktrees(repo.mainPath);
    expect(discovered.map((worktree) => worktree.path)).toEqual([repo.mainPath]);

    const again = await engine.cleanStaleWorktrees(repo.mainPath);
    expect(again).toEqual({ removed: [], stoppedProcesses: [], releasedPorts: [], errors: [] });

    // Freed ports can be allocated to a new worktree in the same repository.
    const next = await repo.createWorktree('agent-next');
    const prepared = await engine.prepareWorktree(next);
    expect(prepared.status).toBe('prepared');
    expect(prepared.ports.map((allocation) => allocation.port).sort()).toEqual([base, base + 10]);
    await engine.stopServices(next).catch(() => undefined);
  });

  it('does not signal unrelated processes when a recorded PID was reused', async () => {
    const base = await findFreePortBlock(10);
    const repo = trackRepo(await createTestRepo());
    await writeCommitConfig(repo, {
      dependencyStrategy: 'symlink',
      ports: { strategy: 'incremental', ranges: { default: [base, base + 9] } },
      services: [
        {
          name: 'backend',
          directory: '.',
          command: 'node server.mjs',
          portVariable: 'API_PORT',
          healthCheck: { type: 'tcp', intervalMs: 100, timeoutMs: 4000 },
        },
      ],
    });
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-reused');
    const engine = createTestEngine();
    const started = await engine.prepareAndStart(agent);
    expect(started.ready).toBe(true);
    const pid = started.services[0]!.pid!;

    // Stop the service normally, then tamper with state.db so the stored record
    // points at a live unrelated process with a different command.
    await engine.stopServices(agent);
    await waitFor(() => !isPidAlive(pid), 3000);
    await repo.git(['worktree', 'remove', '--force', agent]);

    const { DatabaseSync } = await import('node:sqlite');
    const dbPath = path.join(repo.mainPath, '.git', 'branchdock', 'state.db');
    const db = new DatabaseSync(dbPath);
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      db.prepare(
        "UPDATE processes SET pid = ?, status = 'running', start_token = 'tampered-token', command_signature = 'unrelated process'",
      ).run(process.pid);
    } finally {
      db.close();
    }

    const result = await engine.cleanStaleWorktrees(repo.mainPath);
    // The unrelated process (this test runner) must still be alive.
    expect(isPidAlive(process.pid)).toBe(true);
    expect(result.errors.some((entry) => entry.code === 'PROCESS_OWNERSHIP_MISMATCH')).toBe(true);
    expect(result.removed).toHaveLength(1);
    expect(result.stoppedProcesses).toEqual([]);
    expect(isPidAlive(pid)).toBe(false);

    // The stale state is gone, so a second cleanup has nothing to do.
    const second = await engine.cleanStaleWorktrees(repo.mainPath);
    expect(second.errors).toEqual([]);
    expect(second.removed).toEqual([]);
  });
});
