import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMainNodeModules,
  createTestEngine,
  createTestRepo,
  findFreePortBlock,
  httpGet,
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

describe('integration: multi-agent validation', () => {
  it('prepares, starts, and isolates three worktrees across three engine instances', async () => {
    const base = await findFreePortBlock(12);
    const repo = trackRepo(await createTestRepo());
    await writeCommitConfig(repo, {
      dependencyStrategy: 'symlink',
      ports: { strategy: 'incremental', ranges: { web: [base, base + 11] } },
      services: [
        {
          name: 'web',
          directory: '.',
          command: 'node server.mjs',
          portVariable: 'PORT',
          healthCheck: { type: 'http', path: '/', intervalMs: 100, timeoutMs: 10000 },
        },
      ],
    });
    await createMainNodeModules(repo);

    const agentA = await repo.createWorktree('agent-a');
    const agentB = await repo.createWorktree('agent-b');
    const agentC = await repo.createWorktree('agent-c');
    const agents = [agentA, agentB, agentC];

    const engines = agents.map(() => createTestEngine());
    cleanups.push(async () => {
      await Promise.all(engines.map((engine, index) => engine.stopServices(agents[index]!).catch(() => undefined)));
    });

    const prepared = await Promise.all(agents.map((agent, index) => engines[index]!.prepareWorktree(agent)));
    for (const result of prepared) {
      expect(result.status).toBe('prepared');
      expect(result.ports).toHaveLength(1);
    }
    const ports = prepared.map((result) => result.ports[0]!.port);
    expect(new Set(ports).size).toBe(3);

    const started = await Promise.all(agents.map((agent, index) => engines[index]!.prepareAndStart(agent)));
    for (const result of started) {
      expect(result.ready).toBe(true);
      expect(result.services).toHaveLength(1);
      expect(result.services[0]).toMatchObject({ name: 'web', status: 'ready', ready: true });
    }

    for (let index = 0; index < agents.length; index += 1) {
      const port = started[index]!.services[0]!.port!;
      const response = await httpGet(port, '/');
      expect(response.status).toBe(200);
      expect(response.body).toContain(`ok web ${port}`);
    }

    const statuses = await Promise.all(agents.map((agent, index) => engines[index]!.getStatus(agent)));
    for (const status of statuses) {
      expect(status.preparation.status).toBe('ready');
      expect(status.services).toHaveLength(1);
      expect(status.services[0]?.runtime).toBe('running');
      expect(status.services[0]?.healthy).toBe(true);
    }

    await Promise.all(agents.map((agent, index) => engines[index]!.stopServices(agent)));
    for (const port of ports) {
      await expect(httpGet(port, '/')).rejects.toThrow();
    }
  }, 60_000);
});