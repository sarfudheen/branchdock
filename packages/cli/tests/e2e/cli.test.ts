import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type {
  CleanupResult,
  PortAllocation,
  PrepareAndStartResult,
  PreparationResult,
  ServiceResult,
  Worktree,
  WorktreeEnvironmentStatus,
} from '../../../core/src/index.js';
import {
  createMainNodeModules,
  createTestRepo,
  findFreePortBlock,
  httpGet,
  writeCommitConfig,
  type TestRepo,
} from '../../../core/tests/integration/fixtures.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const cliBin = path.join(repoRoot, 'packages/cli/dist/index.js');

beforeAll(async () => {
  await fs.access(cliBin);
});

interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], cwd: string): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliBin, ...args], {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

interface ErrorDocument {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

interface Envelope<T> {
  ok: boolean;
  command: string;
  data?: T;
  error?: ErrorDocument;
}

interface BulkEntry<T> {
  path: string;
  ok: boolean;
  data?: T;
  error?: ErrorDocument;
}

function parseEnvelope<T>(result: CliResult): Envelope<T> {
  expect(result.stdout.trim().length).toBeGreaterThan(0);
  return JSON.parse(result.stdout) as Envelope<T>;
}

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

function trackStop(repo: TestRepo, worktreePath: string): void {
  cleanups.push(async () => {
    await runCli(['stop', '--path', worktreePath, '--json'], repo.mainPath);
  });
}

function twoServiceConfig(
  portBase: number,
  dependencyStrategy: 'symlink' | 'cached-install' = 'symlink',
): Record<string, unknown> {
  return {
    dependencyStrategy,
    ports: {
      strategy: 'incremental',
      ranges: {
        web: [portBase, portBase + 9],
        api: [portBase + 10, portBase + 19],
      },
    },
    services: [
      {
        name: 'web',
        directory: '.',
        command: 'node server.mjs',
        portVariable: 'PORT',
        dependsOn: ['api'],
        healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 15_000 },
      },
      {
        name: 'api',
        directory: '.',
        command: 'node server.mjs',
        portVariable: 'API_PORT',
        healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 15_000 },
      },
    ],
  };
}

describe('CLI end-to-end', () => {
  it('discovers worktrees and returns JSON usage errors with stable exit codes', async () => {
    const repo = trackRepo(await createTestRepo());
    const agent = await repo.createWorktree('agent-a');

    const json = await runCli(['discover', '--json'], repo.mainPath);
    expect(json.code).toBe(0);
    expect(json.stderr).toBe('');
    const envelope = parseEnvelope<Worktree[]>(json);
    expect(envelope.ok).toBe(true);
    expect(envelope.command).toBe('discover');
    const worktrees = envelope.data ?? [];
    expect(worktrees).toHaveLength(2);
    expect(worktrees.find((worktree) => worktree.isMain)?.path).toBe(repo.mainPath);
    expect(worktrees.find((worktree) => worktree.isMain)?.branch).toBe('main');
    expect(worktrees.find((worktree) => worktree.path === agent)?.branch).toBe('feature/agent-a');

    const human = await runCli(['discover'], repo.mainPath);
    expect(human.code).toBe(0);
    expect(human.stdout).toContain(repo.mainPath);
    expect(human.stdout).toContain(agent);

    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'wtm-cli-outside-'));
    try {
      const notRepo = await runCli(['discover', '--json'], outside);
      expect(notRepo.code).toBe(3);
      const errorEnvelope = parseEnvelope<never>(notRepo);
      expect(errorEnvelope.ok).toBe(false);
      expect(errorEnvelope.error?.code).toBe('NOT_A_GIT_REPOSITORY');
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }

    const unknown = await runCli(['bogus', '--json'], repo.mainPath);
    expect(unknown.code).toBe(2);
    const unknownEnvelope = parseEnvelope<never>(unknown);
    expect(unknownEnvelope.ok).toBe(false);
    expect(unknownEnvelope.error?.code).toBe('USAGE_ERROR');
    expect(unknownEnvelope.error?.message).toContain("unknown command 'bogus'");

    const conflict = await runCli(['status', '--path', agent, '--all', '--json'], repo.mainPath);
    expect(conflict.code).toBe(2);
    expect(parseEnvelope<never>(conflict).error?.code).toBe('USAGE_ERROR');

    const missingService = await runCli(['logs', '--json'], repo.mainPath);
    expect(missingService.code).toBe(2);
    expect(parseEnvelope<never>(missingService).error?.message).toContain('--service');

    const badTail = await runCli(
      ['logs', '--service', 'web', '--tail', '0', '--json'],
      repo.mainPath,
    );
    expect(badTail.code).toBe(2);
    expect(parseEnvelope<never>(badTail).error?.code).toBe('USAGE_ERROR');

    const noCommand = await runCli(['--json'], repo.mainPath);
    expect(noCommand.code).toBe(2);
    expect(parseEnvelope<never>(noCommand).error?.code).toBe('USAGE_ERROR');

    const plain = await runCli(['bogus'], repo.mainPath);
    expect(plain.code).toBe(2);
    expect(plain.stdout).toBe('');
    expect(plain.stderr).toContain("unknown command 'bogus'");

    const help = await runCli(['--help'], repo.mainPath);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('Usage: bd');
  }, 60_000);

  it('prepares a worktree and reports status and ports', async () => {
    const base = await findFreePortBlock(20);
    const repo = trackRepo(await createTestRepo());
    await writeCommitConfig(repo, twoServiceConfig(base));
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-a');
    trackStop(repo, agent);

    const before = await runCli(['status', '--path', agent, '--json'], repo.mainPath);
    expect(before.code).toBe(0);
    const beforeEnvelope = parseEnvelope<WorktreeEnvironmentStatus>(before);
    expect(beforeEnvelope.ok).toBe(true);
    expect(beforeEnvelope.data?.preparation.status).toBe('discovered');
    expect(beforeEnvelope.data?.services).toEqual([]);

    const prepared = await runCli(['prepare', '--path', agent, '--json'], repo.mainPath);
    expect(prepared.code).toBe(0);
    const preparedEnvelope = parseEnvelope<PreparationResult>(prepared);
    expect(preparedEnvelope.ok).toBe(true);
    expect(preparedEnvelope.data?.status).toBe('prepared');
    expect(preparedEnvelope.data?.worktree.path).toBe(agent);
    expect(preparedEnvelope.data?.worktree.id).toMatch(/^wt_[0-9a-f]{16}$/);
    const services = preparedEnvelope.data?.services ?? [];
    expect(services.map((service) => service.name).sort()).toEqual(['api', 'web']);
    expect(services.find((service) => service.name === 'web')?.port).toBe(base);
    expect(services.find((service) => service.name === 'api')?.port).toBe(base + 10);

    const envFile = await fs.readFile(path.join(agent, '.env.worktree.local'), 'utf8');
    expect(envFile).toContain(`BRANCHDOCK_WEB_PORT="${base}"`);
    expect(envFile).toContain(`BRANCHDOCK_API_PORT="${base + 10}"`);

    const again = await runCli(['prepare', '--path', agent, '--json'], repo.mainPath);
    expect(again.code).toBe(0);
    expect(parseEnvelope<PreparationResult>(again).data?.status).toBe('already-prepared');

    const human = await runCli(['prepare', '--path', agent], repo.mainPath);
    expect(human.code).toBe(0);
    expect(human.stdout).toContain(`${agent}: already-prepared`);
    expect(human.stdout).toContain('dependencies: symlink');

    const ports = await runCli(['ports', '--path', agent, '--json'], repo.mainPath);
    expect(ports.code).toBe(0);
    const portsEnvelope = parseEnvelope<PortAllocation[]>(ports);
    expect(
      (portsEnvelope.data ?? []).map((allocation) => [allocation.serviceName, allocation.port]).sort(),
    ).toEqual([
      ['api', base + 10],
      ['web', base],
    ]);

    const humanPorts = await runCli(['ports', '--path', agent], repo.mainPath);
    expect(humanPorts.code).toBe(0);
    expect(humanPorts.stdout).toContain(`web: ${base}`);
    expect(humanPorts.stdout).toContain(`api: ${base + 10}`);

    const status = await runCli(['status', '--path', agent, '--json'], repo.mainPath);
    expect(status.code).toBe(0);
    const statusEnvelope = parseEnvelope<WorktreeEnvironmentStatus>(status);
    expect(statusEnvelope.data?.preparation.status).toBe('ready');
    expect(statusEnvelope.data?.services.map((service) => service.name).sort()).toEqual([
      'api',
      'web',
    ]);
    expect(statusEnvelope.data?.services.every((service) => service.runtime === 'stopped')).toBe(
      true,
    );
  }, 60_000);

  it('starts, inspects, logs, restarts, and stops services across CLI processes', async () => {
    const base = await findFreePortBlock(20);
    const repo = trackRepo(await createTestRepo());
    await writeCommitConfig(repo, twoServiceConfig(base));
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-a');
    const unprepared = await repo.createWorktree('agent-b');
    trackStop(repo, agent);
    trackStop(repo, unprepared);

    const notPrepared = await runCli(['start', '--path', unprepared, '--json'], repo.mainPath);
    expect(notPrepared.code).toBe(3);
    expect(parseEnvelope<never>(notPrepared).error?.code).toBe('WORKTREE_NOT_PREPARED');

    const prepared = await runCli(['prepare', '--path', agent, '--json'], repo.mainPath);
    expect(prepared.code).toBe(0);

    const unknownService = await runCli(
      ['start', '--path', agent, '--service', 'missing', '--json'],
      repo.mainPath,
    );
    expect(unknownService.code).toBe(7);
    expect(parseEnvelope<never>(unknownService).error?.code).toBe('SERVICE_NOT_FOUND');

    // Selecting web also starts its dependency api.
    const started = await runCli(
      ['start', '--path', agent, '--service', 'web', '--json'],
      repo.mainPath,
    );
    expect(started.code).toBe(0);
    const startedEnvelope = parseEnvelope<ServiceResult[]>(started);
    expect(startedEnvelope.ok).toBe(true);
    const startedServices = startedEnvelope.data ?? [];
    expect(startedServices.map((service) => service.name)).toEqual(['api', 'web']);
    expect(startedServices.every((service) => service.ready)).toBe(true);
    const webResult = startedServices.find((service) => service.name === 'web');
    const apiResult = startedServices.find((service) => service.name === 'api');
    expect(webResult?.port).toBe(base);
    expect(apiResult?.port).toBe(base + 10);
    expect(webResult?.urls).toEqual([`http://localhost:${base}`]);

    // The CLI process has exited; the detached services must stay alive.
    expect((await httpGet(base, '/health')).status).toBe(200);

    const status = await runCli(['status', '--path', agent, '--json'], repo.mainPath);
    expect(status.code).toBe(0);
    const statusEnvelope = parseEnvelope<WorktreeEnvironmentStatus>(status);
    const runningServices = statusEnvelope.data?.services ?? [];
    expect(runningServices).toHaveLength(2);
    for (const service of runningServices) {
      expect(service.runtime).toBe('running');
      expect(service.healthy).toBe(true);
      expect(service.pid).toBeGreaterThan(0);
    }

    const idempotent = await runCli(['start', '--path', agent, '--json'], repo.mainPath);
    expect(idempotent.code).toBe(0);
    const idempotentEnvelope = parseEnvelope<ServiceResult[]>(idempotent);
    expect(idempotentEnvelope.data?.every((service) => service.status === 'already-running')).toBe(
      true,
    );
    expect(idempotentEnvelope.data?.find((service) => service.name === 'web')?.pid).toBe(
      webResult?.pid,
    );

    const logsJson = await runCli(
      ['logs', '--path', agent, '--service', 'web', '--json'],
      repo.mainPath,
    );
    expect(logsJson.code).toBe(0);
    const logsEnvelope = parseEnvelope<{ service: string; logs: string }>(logsJson);
    expect(logsEnvelope.data?.service).toBe('web');
    expect(logsEnvelope.data?.logs).toContain('READY web');

    const logsHuman = await runCli(
      ['logs', '--path', agent, '--service', 'web', '--tail', '5'],
      repo.mainPath,
    );
    expect(logsHuman.code).toBe(0);
    expect(logsHuman.stdout).toContain('READY web');

    const missingLogs = await runCli(
      ['logs', '--path', agent, '--service', 'missing', '--json'],
      repo.mainPath,
    );
    expect(missingLogs.code).toBe(7);
    expect(parseEnvelope<never>(missingLogs).error?.code).toBe('SERVICE_NOT_FOUND');

    const restarted = await runCli(
      ['restart', '--path', agent, '--service', 'web', '--json'],
      repo.mainPath,
    );
    expect(restarted.code).toBe(0);
    const restartedEnvelope = parseEnvelope<ServiceResult[]>(restarted);
    expect(restartedEnvelope.data?.map((service) => service.name)).toEqual(['api', 'web']);
    expect(restartedEnvelope.data?.every((service) => service.ready)).toBe(true);
    expect(restartedEnvelope.data?.find((service) => service.name === 'web')?.pid).not.toBe(
      webResult?.pid,
    );
    expect(restartedEnvelope.data?.find((service) => service.name === 'api')?.pid).not.toBe(
      apiResult?.pid,
    );

    // Stopping api also stops its dependent web.
    const stopped = await runCli(
      ['stop', '--path', agent, '--service', 'api', '--json'],
      repo.mainPath,
    );
    expect(stopped.code).toBe(0);
    expect(parseEnvelope<{ stopped: boolean }>(stopped).data?.stopped).toBe(true);

    const afterStop = await runCli(['status', '--path', agent, '--json'], repo.mainPath);
    const afterStopEnvelope = parseEnvelope<WorktreeEnvironmentStatus>(afterStop);
    expect(afterStopEnvelope.data?.services.every((service) => service.runtime === 'stopped')).toBe(
      true,
    );
    await expect(httpGet(base, '/health')).rejects.toThrow();

    const stopAgain = await runCli(['stop', '--path', agent, '--json'], repo.mainPath);
    expect(stopAgain.code).toBe(0);
    expect(parseEnvelope<{ stopped: boolean }>(stopAgain).data?.stopped).toBe(true);
  }, 90_000);

  it('returns a service exit code with partial-failure data when a service fails', async () => {
    const base = await findFreePortBlock(20);
    const repo = trackRepo(await createTestRepo());
    await writeCommitConfig(repo, {
      dependencyStrategy: 'symlink',
      ports: { strategy: 'incremental', ranges: { default: [base, base + 19] } },
      services: [
        {
          name: 'bad',
          directory: '.',
          command: 'node does-not-exist.mjs',
          portVariable: 'BAD_PORT',
          healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 2000 },
        },
        {
          name: 'worker',
          directory: '.',
          command: 'node server.mjs',
          portVariable: 'WORKER_PORT',
          dependsOn: ['bad'],
          healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 8000 },
        },
        {
          name: 'ok',
          directory: '.',
          command: 'node server.mjs',
          portVariable: 'PORT',
          healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 8000 },
        },
      ],
    });
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-a');
    trackStop(repo, agent);

    const result = await runCli(['prepare-start', '--path', agent, '--json'], repo.mainPath);
    expect(result.code).toBe(7);
    const envelope = parseEnvelope<PrepareAndStartResult>(result);
    expect(envelope.ok).toBe(false);
    expect(envelope.error).toBeUndefined();
    expect(envelope.data?.ready).toBe(false);
    expect(envelope.data?.failedServices).toEqual(['bad']);
    expect(envelope.data?.blockedServices).toEqual(['worker']);
    const services = envelope.data?.services ?? [];
    expect(services.map((service) => service.name)).toEqual(['bad', 'worker', 'ok']);
    expect(services[0]).toMatchObject({ name: 'bad', status: 'failed', ready: false });
    expect(services[0]?.error?.code).toBe('SERVICE_START_FAILED');
    expect(services[1]).toMatchObject({ name: 'worker', status: 'blocked', ready: false });
    expect(services[1]?.error?.code).toBe('SERVICE_DEPENDENCY_FAILED');
    expect(services[2]).toMatchObject({ name: 'ok', status: 'ready', ready: true });
    const okPort = services[2]?.port;
    expect(okPort).toBeTypeOf('number');
    expect((await httpGet(okPort!, '/health')).status).toBe(200);

    const stopped = await runCli(['stop', '--path', agent, '--json'], repo.mainPath);
    expect(stopped.code).toBe(0);

    const start = await runCli(['start', '--path', agent, '--json'], repo.mainPath);
    expect(start.code).toBe(7);
    const startEnvelope = parseEnvelope<ServiceResult[]>(start);
    expect(startEnvelope.ok).toBe(false);
    expect(startEnvelope.error).toBeUndefined();
    expect(startEnvelope.data?.find((service) => service.name === 'bad')?.error?.code).toBe(
      'SERVICE_START_FAILED',
    );

    const human = await runCli(['start', '--path', agent], repo.mainPath);
    expect(human.code).toBe(7);
    expect(human.stdout).toContain('bad: failed');
    expect(human.stderr).toContain('bad');
  }, 60_000);

  it('applies --all to every registered worktree with per-worktree results', async () => {
    const base = await findFreePortBlock(30);
    const repo = trackRepo(await createTestRepo());
    await writeCommitConfig(repo, twoServiceConfig(base, 'cached-install'));
    const agentA = await repo.createWorktree('agent-a');
    trackStop(repo, repo.mainPath);
    trackStop(repo, agentA);

    const prepared = await runCli(['prepare', '--all', '--json'], repo.mainPath);
    expect(prepared.code).toBe(0);
    const preparedEnvelope = parseEnvelope<BulkEntry<PreparationResult>[]>(prepared);
    expect(preparedEnvelope.ok).toBe(true);
    expect(preparedEnvelope.data).toHaveLength(2);
    const preparedPaths = (preparedEnvelope.data ?? []).map((entry) => entry.path);
    expect(preparedPaths).toContain(repo.mainPath);
    expect(preparedPaths).toContain(agentA);
    for (const entry of preparedEnvelope.data ?? []) {
      expect(entry.ok).toBe(true);
      expect(entry.data?.status).toBe('prepared');
    }
    const allPorts = (preparedEnvelope.data ?? []).flatMap(
      (entry) => entry.data?.ports.map((allocation) => allocation.port) ?? [],
    );
    expect(allPorts.sort((a, b) => a - b)).toEqual([base, base + 1, base + 10, base + 11]);

    const agentB = await repo.createWorktree('agent-b');
    trackStop(repo, agentB);

    const status = await runCli(['status', '--all', '--json'], repo.mainPath);
    expect(status.code).toBe(0);
    const statusEnvelope = parseEnvelope<BulkEntry<WorktreeEnvironmentStatus>[]>(status);
    expect(statusEnvelope.ok).toBe(true);
    expect(statusEnvelope.data).toHaveLength(3);
    const statusB = statusEnvelope.data?.find((entry) => entry.path === agentB);
    expect(statusB?.ok).toBe(true);
    expect(statusB?.data?.preparation.status).toBe('discovered');

    const start = await runCli(['start', '--all', '--json'], repo.mainPath);
    expect(start.code).toBe(3);
    const startEnvelope = parseEnvelope<BulkEntry<ServiceResult[]>[]>(start);
    expect(startEnvelope.ok).toBe(false);
    expect(startEnvelope.data).toHaveLength(3);
    const failedB = startEnvelope.data?.find((entry) => entry.path === agentB);
    expect(failedB?.ok).toBe(false);
    expect(failedB?.error?.code).toBe('WORKTREE_NOT_PREPARED');
    for (const worktreePath of [repo.mainPath, agentA]) {
      const entry = startEnvelope.data?.find((item) => item.path === worktreePath);
      expect(entry?.ok).toBe(true);
      expect(entry?.data?.every((service) => service.ready)).toBe(true);
    }
    const startedA = startEnvelope.data?.find((entry) => entry.path === agentA);
    const webPortA = startedA?.data?.find((service) => service.name === 'web')?.port;
    expect((await httpGet(webPortA!, '/health')).status).toBe(200);

    const stopped = await runCli(['stop', '--all', '--json'], repo.mainPath);
    expect(stopped.code).toBe(0);
    const stoppedEnvelope = parseEnvelope<BulkEntry<{ stopped: boolean }>[]>(stopped);
    expect(stoppedEnvelope.ok).toBe(true);
    expect(stoppedEnvelope.data).toHaveLength(3);
    expect(
      stoppedEnvelope.data?.every((entry) => entry.ok && entry.data?.stopped === true),
    ).toBe(true);
    await expect(httpGet(webPortA!, '/health')).rejects.toThrow();

    const humanStatus = await runCli(['status', '--all'], repo.mainPath);
    expect(humanStatus.code).toBe(0);
    expect(humanStatus.stdout).toContain(`== ${repo.mainPath} ==`);
    expect(humanStatus.stdout).toContain(`== ${agentA} ==`);
  }, 60_000);

  it('cleans stale worktrees while their services are running', async () => {
    const base = await findFreePortBlock(20);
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
    const config = twoServiceConfig(base) as { services: { command: string }[] };
    for (const service of config.services) {
      service.command = serviceCommand;
    }
    await writeCommitConfig(repo, config);
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-a');
    trackStop(repo, agent);

    const started = await runCli(['prepare-start', '--path', agent, '--json'], repo.mainPath);
    expect(started.code).toBe(0);
    const startedEnvelope = parseEnvelope<PrepareAndStartResult>(started);
    expect(startedEnvelope.data?.ready).toBe(true);
    expect(startedEnvelope.data?.services.find((service) => service.name === 'web')?.port).toBe(base);
    expect((await httpGet(base, '/health')).status).toBe(200);

    await repo.git(['worktree', 'remove', '--force', agent]);
    await expect(fs.access(agent)).rejects.toThrow();

    const cleaned = await runCli(['clean', '--json'], repo.mainPath);
    expect(cleaned.code).toBe(0);
    const cleanedEnvelope = parseEnvelope<CleanupResult>(cleaned);
    expect(cleanedEnvelope.ok).toBe(true);
    expect(cleanedEnvelope.data?.errors).toEqual([]);
    expect(cleanedEnvelope.data?.removed).toHaveLength(1);
    expect(cleanedEnvelope.data?.removed[0]?.path).toBe(agent);
    expect(cleanedEnvelope.data?.stoppedProcesses).toHaveLength(2);
    expect(cleanedEnvelope.data?.releasedPorts.sort((a, b) => a - b)).toEqual([base, base + 10]);
    await expect(httpGet(base, '/health')).rejects.toThrow();

    const again = await runCli(['clean', '--json'], repo.mainPath);
    expect(again.code).toBe(0);
    expect(parseEnvelope<CleanupResult>(again).data).toEqual({
      removed: [],
      stoppedProcesses: [],
      releasedPorts: [],
      errors: [],
    });

    const human = await runCli(['clean'], repo.mainPath);
    expect(human.code).toBe(0);
    expect(human.stdout).toContain('Removed 0 stale worktree(s)');
  }, 60_000);

  it('exits with the process error code when cleanup finds a reused PID', async () => {
    const base = await findFreePortBlock(10);
    const repo = trackRepo(await createTestRepo());
    await writeCommitConfig(repo, {
      dependencyStrategy: 'symlink',
      ports: { strategy: 'incremental', ranges: { default: [base, base + 9] } },
      services: [
        {
          name: 'api',
          directory: '.',
          command: 'node server.mjs',
          portVariable: 'API_PORT',
          healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 8000 },
        },
      ],
    });
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-a');
    trackStop(repo, agent);

    const started = await runCli(['prepare-start', '--path', agent, '--json'], repo.mainPath);
    expect(started.code).toBe(0);
    expect((await runCli(['stop', '--path', agent, '--json'], repo.mainPath)).code).toBe(0);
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

    const cleaned = await runCli(['clean', '--json'], repo.mainPath);
    expect(cleaned.code).toBe(8);
    const envelope = parseEnvelope<CleanupResult>(cleaned);
    expect(envelope.ok).toBe(false);
    expect(envelope.error).toBeUndefined();
    expect(envelope.data?.errors.map((error) => error.code)).toContain('PROCESS_OWNERSHIP_MISMATCH');
    expect(envelope.data?.removed).toHaveLength(1);
    expect(envelope.data?.stoppedProcesses).toEqual([]);
  }, 60_000);
});
