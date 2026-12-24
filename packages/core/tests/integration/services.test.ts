import { promises as fs } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createEventBus } from '../../src/events/bus.js';
import { isPortBindable } from '../../src/ports/allocator.js';
import { isPidAlive } from '../../src/processes/ownership.js';
import {
  createMainNodeModules,
  createTestEngine,
  createTestRepo,
  findFreePortBlock,
  httpGet,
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

function fullServicesConfig(base: number, extra: Record<string, unknown> = {}) {
  return {
    dependencyStrategy: 'symlink',
    maxConcurrentServices: 12,
    ports: {
      strategy: 'incremental',
      ranges: {
        backend: [base, base + 9],
        frontend: [base + 10, base + 19],
        default: [base + 20, base + 29],
      },
    },
    services: [
      {
        name: 'frontend',
        directory: '.',
        command: 'node server.mjs',
        portVariable: 'VITE_PORT',
        dependsOn: ['backend'],
        healthCheck: { type: 'http', path: '/', intervalMs: 100, timeoutMs: 8000 },
      },
      {
        name: 'backend',
        directory: '.',
        command: 'node server.mjs',
        portVariable: 'API_PORT',
        healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 8000 },
      },
      {
        name: 'worker',
        directory: '.',
        command: 'node server.mjs',
        portVariable: 'WORKER_PORT',
        healthCheck: { type: 'stdout', pattern: 'READY', timeoutMs: 8000 },
      },
    ],
    ...extra,
  };
}

async function setupAgent(base: number, config: unknown): Promise<{
  repo: TestRepo;
  agent: string;
}> {
  const repo = trackRepo(await createTestRepo());
  await writeCommitConfig(repo, config);
  await createMainNodeModules(repo);
  const agent = await repo.createWorktree('agent-services');
  return { repo, agent };
}

interface Blocker {
  server: net.Server;
  close(): Promise<void>;
}

async function occupyPort(port: number): Promise<Blocker> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.resume();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () => resolve());
  });
  return {
    server,
    async close() {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('integration: service lifecycle', () => {
  it('starts services in dependency order, reports URLs, logs, status, and stops cleanly', async () => {
    const base = await findFreePortBlock(30);
    const { repo, agent } = await setupAgent(base, fullServicesConfig(base));
    const bus = createEventBus();
    const readyEvents: string[] = [];
    bus.on('service:ready', (payload) => readyEvents.push(`${payload.serviceName}:${payload.checkedBy}`));
    const engine = createTestEngine({ events: bus });
    cleanups.push(async () => {
      await engine.stopServices(agent).catch(() => undefined);
    });

    const started = await engine.prepareAndStart(agent);
    expect(started.ready).toBe(true);
    expect(started.failedServices).toEqual([]);
    expect(started.blockedServices).toEqual([]);
    expect(started.preparation.status).toBe('prepared');
    expect(started.services.map((service) => service.name)).toEqual(['backend', 'frontend', 'worker']);
    for (const service of started.services) {
      expect(service.status).toBe('ready');
      expect(service.ready).toBe(true);
      expect(service.error).toBeNull();
      expect(service.pid).toBeGreaterThan(0);
    }
    expect(readyEvents).toEqual(['backend:http', 'frontend:http', 'worker:stdout']);

    const byName = new Map(started.services.map((service) => [service.name, service]));
    const backend = byName.get('backend')!;
    const frontend = byName.get('frontend')!;
    const worker = byName.get('worker')!;
    expect(backend.port).toBe(base);
    expect(frontend.port).toBe(base + 10);
    expect(worker.port).toBe(base + 20);
    expect(backend.urls).toEqual([`http://localhost:${base}`]);
    expect(frontend.urls).toEqual([`http://localhost:${base + 10}`]);
    expect(worker.urls).toEqual([`http://localhost:${base + 20}`]);

    const health = await httpGet(backend.port!, '/health');
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toMatchObject({ ok: true, port: base, name: 'backend' });
    const root = await httpGet(frontend.port!, '/');
    expect(root.status).toBe(200);
    expect(root.body).toContain(`frontend ${base + 10}`);
    expect((await httpGet(worker.port!, '/health')).status).toBe(200);

    const backendLog = await engine.getServiceLogs(agent, 'backend');
    expect(backendLog).toContain(`READY backend ${base}`);
    expect(await engine.getServiceLogs(agent, 'backend', { tail: 1 })).toBe(`READY backend ${base}`);

    const status = await engine.getStatus(agent);
    expect(status.preparation.status).toBe('ready');
    expect(status.services.map((service) => service.name)).toEqual(['frontend', 'backend', 'worker']);
    for (const service of status.services) {
      expect(service.runtime).toBe('running');
      expect(service.healthy).toBe(true);
      expect(service.health).toBe('healthy');
      expect(service.pid).toBeGreaterThan(0);
      expect(isPidAlive(service.pid!)).toBe(true);
      expect(service.stalePidReconciled).toBe(false);
    }

    // Second prepareAndStart is idempotent and does not spawn duplicates.
    const again = await engine.prepareAndStart(agent);
    expect(again.preparation.status).toBe('already-prepared');
    expect(again.ready).toBe(true);
    expect(again.services.map((service) => service.status)).toEqual([
      'already-running',
      'already-running',
      'already-running',
    ]);
    expect(again.services.find((service) => service.name === 'backend')?.pid).toBe(backend.pid);
    expect(again.services.find((service) => service.name === 'worker')?.pid).toBe(worker.pid);

    // Stopping backend also stops its running dependent frontend, but not worker.
    await engine.stopServices(agent, ['backend']);
    const afterStopBackend = await engine.getStatus(agent);
    const statusOf = (name: string) => afterStopBackend.services.find((service) => service.name === name)!;
    expect(statusOf('backend').runtime).toBe('stopped');
    expect(statusOf('frontend').runtime).toBe('stopped');
    expect(statusOf('worker').runtime).toBe('running');
    expect(isPidAlive(backend.pid!)).toBe(false);
    expect(isPidAlive(frontend.pid!)).toBe(false);
    expect(isPidAlive(worker.pid!)).toBe(true);
    expect((await httpGet(worker.port!, '/health')).status).toBe(200);

    // Starting frontend brings backend back and skips the already-running worker.
    const restartedFrontend = await engine.startServices(agent, ['frontend']);
    expect(restartedFrontend.map((service) => service.name)).toEqual(['backend', 'frontend']);
    expect(restartedFrontend.map((service) => service.status)).toEqual(['ready', 'ready']);
    const afterStartFrontend = await engine.getStatus(agent);
    expect(afterStartFrontend.services.find((service) => service.name === 'worker')?.pid).toBe(worker.pid);

    // Stopping frontend leaves backend running.
    await engine.stopServices(agent, ['frontend']);
    const onlyBackend = await engine.getStatus(agent);
    expect(onlyBackend.services.find((service) => service.name === 'frontend')?.runtime).toBe('stopped');
    expect(onlyBackend.services.find((service) => service.name === 'backend')?.runtime).toBe('running');

    // Restarting frontend restarts backend (dependency) and leaves worker untouched.
    const restarted = await engine.restartServices(agent, ['frontend']);
    expect(restarted.map((service) => service.name)).toEqual(['backend', 'frontend']);
    expect(restarted.every((service) => service.ready)).toBe(true);
    const afterRestart = await engine.getStatus(agent);
    expect(afterRestart.services.find((service) => service.name === 'backend')?.runtime).toBe('running');
    expect(afterRestart.services.find((service) => service.name === 'frontend')?.runtime).toBe('running');
    expect(afterRestart.services.find((service) => service.name === 'worker')?.pid).toBe(worker.pid);

    // Stop all services and confirm processes and sockets are released.
    const runningPids = afterRestart.services
      .map((service) => service.pid)
      .filter((pid): pid is number => pid !== null);
    await engine.stopServices(agent);
    for (const pid of runningPids) {
      await waitFor(() => !isPidAlive(pid), 3000);
    }
    const stopped = await engine.getStatus(agent);
    expect(stopped.services.every((service) => service.runtime === 'stopped')).toBe(true);
    for (const allocation of stopped.ports) {
      await waitFor(() => isPortBindable(allocation.port), 3000);
    }
    await expect(engine.getServiceLogs(agent, 'unknown')).rejects.toMatchObject({
      code: 'SERVICE_NOT_FOUND',
    });

    // Worktree directory itself is never removed by stop.
    await expect(fs.access(path.join(agent, 'server.mjs'))).resolves.toBeUndefined();
  }, 90_000);

  it('reassigns the port and retries when an external process holds the allocated port', async () => {
    const base = await findFreePortBlock(6);
    const { agent } = await setupAgent(base, {
      dependencyStrategy: 'symlink',
      ports: { strategy: 'incremental', ranges: { backend: [base, base + 5] } },
      services: [
        {
          name: 'backend',
          directory: '.',
          command: 'node server.mjs',
          portVariable: 'API_PORT',
          healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 8000 },
        },
      ],
    });
    const bus = createEventBus();
    const reassignments: { previousPort: number; newPort: number; attempt: number }[] = [];
    bus.on('port:reassigned', (payload) =>
      reassignments.push({ previousPort: payload.previousPort, newPort: payload.newPort, attempt: payload.attempt }),
    );
    const engine = createTestEngine({ events: bus });
    cleanups.push(async () => {
      await engine.stopServices(agent).catch(() => undefined);
    });

    const prepared = await engine.prepareWorktree(agent);
    expect(prepared.ports.map((allocation) => allocation.port)).toEqual([base]);

    const blocker = await occupyPort(base);
    cleanups.push(() => blocker.close());

    const started = await engine.startServices(agent);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ name: 'backend', status: 'ready', ready: true, port: base + 1 });
    expect(reassignments).toEqual([{ previousPort: base, newPort: base + 1, attempt: 1 }]);

    const health = await httpGet(base + 1, '/health');
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toMatchObject({ ok: true, port: base + 1 });

    const allocations = await engine.getPorts(agent);
    expect(allocations.map((allocation) => allocation.port)).toEqual([base + 1]);
    const generated = await fs.readFile(path.join(agent, '.env.worktree.local'), 'utf8');
    expect(generated).toContain('API_PORT="' + String(base + 1) + '"');
    expect(generated).toContain('BRANCHDOCK_BACKEND_PORT="' + String(base + 1) + '"');

    // The blocking server is still ours and still listening.
    expect(await isPortBindable(base)).toBe(false);
    await engine.stopServices(agent);
    await blocker.close();
  });

  it('reconciles a stale PID after a service dies and restarts it on demand', async () => {
    const base = await findFreePortBlock(30);
    const { agent } = await setupAgent(base, fullServicesConfig(base));
    const engine = createTestEngine();
    cleanups.push(async () => {
      await engine.stopServices(agent).catch(() => undefined);
    });

    const started = await engine.prepareAndStart(agent);
    expect(started.ready).toBe(true);
    const backend = started.services.find((service) => service.name === 'backend')!;
    const frontend = started.services.find((service) => service.name === 'frontend')!;

    process.kill(backend.pid!, 'SIGKILL');
    await waitFor(() => !isPidAlive(backend.pid!), 3000);

    const status = await engine.getStatus(agent);
    const backendStatus = status.services.find((service) => service.name === 'backend')!;
    const frontendStatus = status.services.find((service) => service.name === 'frontend')!;
    expect(backendStatus.runtime).toBe('failed');
    expect(backendStatus.healthy).toBe(false);
    expect(backendStatus.stalePidReconciled).toBe(true);
    expect(frontendStatus.runtime).toBe('running');
    expect(frontendStatus.pid).toBe(frontend.pid);

    const restarted = await engine.startServices(agent, ['backend']);
    expect(restarted).toHaveLength(1);
    expect(restarted[0]).toMatchObject({ name: 'backend', status: 'ready', ready: true });
    expect(restarted[0]?.pid).not.toBe(backend.pid);
    expect((await httpGet(base, '/health')).status).toBe(200);
    await engine.stopServices(agent);
  });

  it('reports a failed service, blocks its dependents, and still runs independent services', async () => {
    const base = await findFreePortBlock(20);
    const { agent } = await setupAgent(base, {
      dependencyStrategy: 'symlink',
      ports: {
        strategy: 'incremental',
        ranges: { backend: [base, base + 9], default: [base + 10, base + 19] },
      },
      services: [
        {
          name: 'frontend',
          directory: '.',
          command: 'node server.mjs',
          portVariable: 'VITE_PORT',
          dependsOn: ['backend'],
          healthCheck: { type: 'tcp', intervalMs: 100, timeoutMs: 4000 },
        },
        {
          name: 'backend',
          directory: '.',
          command: 'node does-not-exist.mjs',
          portVariable: 'API_PORT',
          healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 4000 },
        },
        {
          name: 'worker',
          directory: '.',
          command: 'node server.mjs',
          portVariable: 'WORKER_PORT',
          healthCheck: { type: 'stdout', pattern: 'READY', timeoutMs: 6000 },
        },
      ],
    });
    const engine = createTestEngine();
    cleanups.push(async () => {
      await engine.stopServices(agent).catch(() => undefined);
    });

    const started = await engine.prepareAndStart(agent);
    expect(started.ready).toBe(false);
    expect(started.failedServices).toEqual(['backend']);
    expect(started.blockedServices).toEqual(['frontend']);
    expect(started.services.map((service) => service.name)).toEqual(['backend', 'frontend', 'worker']);
    expect(started.services[0]).toMatchObject({ name: 'backend', status: 'failed', ready: false });
    expect(started.services[0]?.error?.code).toBe('SERVICE_START_FAILED');
    expect(started.services[1]).toMatchObject({ name: 'frontend', status: 'blocked', ready: false });
    expect(started.services[1]?.error?.code).toBe('SERVICE_DEPENDENCY_FAILED');
    expect(started.services[2]).toMatchObject({ name: 'worker', status: 'ready', ready: true });
    const workerPort = started.services[2]?.port;
    expect(workerPort).toBe(base + 11);
    expect((await httpGet(workerPort!, '/health')).status).toBe(200);

    const status = await engine.getStatus(agent);
    expect(status.services.find((service) => service.name === 'worker')?.runtime).toBe('running');
    expect(status.services.find((service) => service.name === 'frontend')?.runtime).toBe('stopped');
    await engine.stopServices(agent);
  });

  it('enforces maxConcurrentServices per worktree', async () => {
    const base = await findFreePortBlock(30);
    const { agent } = await setupAgent(base, fullServicesConfig(base, { maxConcurrentServices: 2 }));
    const engine = createTestEngine();
    cleanups.push(async () => {
      await engine.stopServices(agent).catch(() => undefined);
    });

    const prepared = await engine.prepareWorktree(agent);
    expect(prepared.status).toBe('prepared');

    await expect(engine.startServices(agent)).rejects.toMatchObject({ code: 'SERVICE_LIMIT_EXCEEDED' });

    // Selecting frontend expands to backend + frontend (2 services), which fits the limit.
    const selected = await engine.startServices(agent, ['frontend']);
    expect(selected.map((service) => service.name)).toEqual(['backend', 'frontend']);
    expect(selected.every((service) => service.ready)).toBe(true);

    await expect(engine.startServices(agent, ['worker'])).rejects.toMatchObject({
      code: 'SERVICE_LIMIT_EXCEEDED',
    });

    const running = await engine.restartServices(agent, ['backend']);
    expect(running.map((service) => service.name)).toEqual(['backend', 'frontend']);
    expect(running.every((service) => service.ready)).toBe(true);
    await engine.stopServices(agent);
  });
});
