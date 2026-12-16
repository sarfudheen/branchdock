import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type {
  PortAllocation,
  PrepareAndStartResult,
  PreparationResult,
  ServiceResult,
  Worktree,
  WorktreeEnvironmentStatus,
} from '../../../core/src/index.js';
import {
  createMainNodeModules,
  createTestEngine,
  createTestRepo,
  findFreePortBlock,
  httpGet,
  writeCommitConfig,
  type TestRepo,
} from '../../../core/tests/integration/fixtures.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const serverBin = path.join(repoRoot, 'packages/mcp-server/dist/index.js');

beforeAll(async () => {
  await fs.access(serverBin);
});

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

function trackStop(worktreePath: string): void {
  cleanups.push(async () => {
    const engine = createTestEngine();
    await engine.stopServices(worktreePath).catch(() => undefined);
  });
}

function safeEnv(): Record<string, string> {
  return { ...getDefaultEnvironment(), GIT_TERMINAL_PROMPT: '0' };
}

async function connectServer(allowedRoots: string): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverBin],
    env: { ...safeEnv(), WORKTREE_MANAGER_ALLOWED_ROOTS: allowedRoots },
  });
  const client = new Client({ name: 'wtm-mcp-test', version: '0.0.0' });
  await client.connect(transport);
  cleanups.push(() => client.close());
  return client;
}

function runServerToExit(
  env: Record<string, string>,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverBin], {
      env,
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

interface ToolResponse {
  isError: boolean;
  text: string;
  data: unknown;
}

interface ToolErrorData {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolResponse> {
  const raw = await client.callTool({ name, arguments: args });
  const result = raw as unknown as {
    isError?: boolean;
    content?: { type?: string; text?: string }[];
  };
  const text = result.content?.find((item) => item.type === 'text')?.text ?? '';
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = undefined;
  }
  return { isError: result.isError === true, text, data };
}

function expectToolError(response: ToolResponse, code: string): ToolErrorData {
  expect(response.isError).toBe(true);
  const error = response.data as ToolErrorData;
  expect(error.code).toBe(code);
  expect(typeof error.message).toBe('string');
  return error;
}

function twoServiceConfig(portBase: number): Record<string, unknown> {
  return {
    dependencyStrategy: 'symlink',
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

describe('MCP server end-to-end', () => {
  it('refuses to start when WORKTREE_MANAGER_ALLOWED_ROOTS is missing or empty', async () => {
    const missing = await runServerToExit(safeEnv());
    expect(missing.code).not.toBe(0);
    expect(missing.stdout).toBe('');
    expect(missing.stderr).toContain('WORKTREE_MANAGER_ALLOWED_ROOTS');

    const empty = await runServerToExit({
      ...safeEnv(),
      WORKTREE_MANAGER_ALLOWED_ROOTS: '',
    });
    expect(empty.code).not.toBe(0);
    expect(empty.stdout).toBe('');
    expect(empty.stderr).toContain('WORKTREE_MANAGER_ALLOWED_ROOTS');
  }, 60_000);

  it('lists tools and rejects paths outside the allowed roots', async () => {
    const repo = trackRepo(await createTestRepo());
    const agent = await repo.createWorktree('agent-a');
    trackStop(agent);
    const client = await connectServer(repo.baseDir);

    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
      'get_service_logs',
      'get_worktree_ports',
      'get_worktree_status',
      'list_worktrees',
      'prepare_and_start_worktree',
      'prepare_worktree',
      'start_services',
      'stop_services',
    ]);
    for (const tool of listed.tools) {
      expect(tool.description?.length ?? 0).toBeGreaterThan(0);
      expect(tool.inputSchema.type).toBe('object');
    }

    const listedResult = await callTool(client, 'list_worktrees', { repoPath: repo.mainPath });
    expect(listedResult.isError).toBe(false);
    const worktrees = listedResult.data as Worktree[];
    expect(worktrees).toHaveLength(2);
    expect(worktrees.map((worktree) => worktree.path)).toContain(agent);

    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wtm-mcp-outside-'));
    cleanups.push(() => fs.rm(outsideDir, { recursive: true, force: true }));

    const denied = await callTool(client, 'list_worktrees', { repoPath: outsideDir });
    const deniedError = expectToolError(denied, 'PATH_NOT_ALLOWED');
    expect(deniedError.details?.path).toBe(outsideDir);

    const deniedStatus = await callTool(client, 'get_worktree_status', {
      worktreePath: outsideDir,
    });
    expectToolError(deniedStatus, 'PATH_NOT_ALLOWED');

    // A symlink inside the allowed root must not reach a target outside it.
    const escapeLink = path.join(repo.baseDir, 'escape-link');
    await fs.symlink(outsideDir, escapeLink, process.platform === 'win32' ? 'junction' : 'dir');
    const escaped = await callTool(client, 'get_worktree_status', { worktreePath: escapeLink });
    expectToolError(escaped, 'PATH_NOT_ALLOWED');

    const traversal = await callTool(client, 'list_worktrees', {
      repoPath: path.join(repo.baseDir, '..'),
    });
    expectToolError(traversal, 'PATH_NOT_ALLOWED');

    // An allowed path that is not a Git repository maps to the engine error.
    const notRepo = await callTool(client, 'list_worktrees', { repoPath: repo.baseDir });
    expectToolError(notRepo, 'NOT_A_GIT_REPOSITORY');

    // Input schema validation rejects missing required arguments.
    const invalid = await callTool(client, 'start_services', {});
    expect(invalid.isError).toBe(true);
    expect(invalid.text.toLowerCase()).toContain('worktreepath');
  }, 60_000);

  it('prepares, starts, inspects, logs, and stops a worktree through MCP tools', async () => {
    const base = await findFreePortBlock(20);
    const repo = trackRepo(await createTestRepo());
    await writeCommitConfig(repo, twoServiceConfig(base));
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-a');
    const unprepared = await repo.createWorktree('agent-b');
    trackStop(agent);
    trackStop(unprepared);
    const client = await connectServer(repo.baseDir);

    const unpreparedStart = await callTool(client, 'start_services', {
      worktreePath: unprepared,
    });
    expectToolError(unpreparedStart, 'WORKTREE_NOT_PREPARED');

    const prepared = await callTool(client, 'prepare_worktree', { worktreePath: agent });
    expect(prepared.isError).toBe(false);
    const preparation = prepared.data as PreparationResult;
    expect(preparation.status).toBe('prepared');
    expect(preparation.services.map((service) => service.name).sort()).toEqual(['api', 'web']);
    const envFile = await fs.readFile(path.join(agent, '.env.worktree.local'), 'utf8');
    expect(envFile).toContain(`WORKTREE_MANAGER_WEB_PORT="${base}"`);
    expect(envFile).toContain(`WORKTREE_MANAGER_API_PORT="${base + 10}"`);

    const ports = await callTool(client, 'get_worktree_ports', { worktreePath: agent });
    expect(ports.isError).toBe(false);
    expect(
      (ports.data as PortAllocation[])
        .map((allocation) => [allocation.serviceName, allocation.port])
        .sort(),
    ).toEqual([
      ['api', base + 10],
      ['web', base],
    ]);

    const statusBefore = await callTool(client, 'get_worktree_status', { worktreePath: agent });
    expect(statusBefore.isError).toBe(false);
    const statusBeforeData = statusBefore.data as WorktreeEnvironmentStatus;
    expect(statusBeforeData.preparation.status).toBe('ready');
    expect(statusBeforeData.services.every((service) => service.runtime === 'stopped')).toBe(true);

    const missingLogs = await callTool(client, 'get_service_logs', {
      worktreePath: agent,
      serviceName: 'missing',
    });
    expectToolError(missingLogs, 'SERVICE_NOT_FOUND');

    // Selecting web also starts its dependency api.
    const started = await callTool(client, 'start_services', {
      worktreePath: agent,
      serviceNames: ['web'],
    });
    expect(started.isError).toBe(false);
    const startedServices = started.data as ServiceResult[];
    expect(startedServices.map((service) => service.name)).toEqual(['api', 'web']);
    expect(startedServices.every((service) => service.ready)).toBe(true);
    expect((await httpGet(base, '/health')).status).toBe(200);

    const statusRunning = await callTool(client, 'get_worktree_status', {
      worktreePath: agent,
    });
    expect(statusRunning.isError).toBe(false);
    const runningData = statusRunning.data as WorktreeEnvironmentStatus;
    expect(runningData.services).toHaveLength(2);
    for (const service of runningData.services) {
      expect(service.runtime).toBe('running');
      expect(service.healthy).toBe(true);
    }

    const logs = await callTool(client, 'get_service_logs', {
      worktreePath: agent,
      serviceName: 'web',
    });
    expect(logs.isError).toBe(false);
    const logsData = logs.data as { service: string; logs: string };
    expect(logsData.service).toBe('web');
    expect(logsData.logs).toContain('READY web');

    const tailed = await callTool(client, 'get_service_logs', {
      worktreePath: agent,
      serviceName: 'web',
      tail: 1,
    });
    expect(tailed.isError).toBe(false);
    expect((tailed.data as { logs: string }).logs).toContain('READY web');

    // Stopping api also stops its dependent web.
    const stopped = await callTool(client, 'stop_services', {
      worktreePath: agent,
      serviceNames: ['api'],
    });
    expect(stopped.isError).toBe(false);
    expect(stopped.data).toEqual({ stopped: true });

    const afterStop = await callTool(client, 'get_worktree_status', {
      worktreePath: agent,
    });
    expect(
      (afterStop.data as WorktreeEnvironmentStatus).services.every(
        (service) => service.runtime === 'stopped',
      ),
    ).toBe(true);
    await expect(httpGet(base, '/health')).rejects.toThrow();
  }, 60_000);

  it('prepares and starts a worktree with prepare_and_start_worktree', async () => {
    const base = await findFreePortBlock(20);
    const repo = trackRepo(await createTestRepo());
    await writeCommitConfig(repo, twoServiceConfig(base));
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-b');
    trackStop(agent);
    const client = await connectServer(repo.baseDir);

    const result = await callTool(client, 'prepare_and_start_worktree', {
      worktreePath: agent,
    });
    expect(result.isError).toBe(false);
    const data = result.data as PrepareAndStartResult;
    expect(data.ready).toBe(true);
    expect(data.preparation.status).toBe('prepared');
    expect(data.services.map((service) => service.name)).toEqual(['api', 'web']);
    expect(data.services.every((service) => service.ready)).toBe(true);
    const web = data.services.find((service) => service.name === 'web');
    expect(web?.port).toBe(base);
    expect((await httpGet(base, '/health')).status).toBe(200);

    const stopped = await callTool(client, 'stop_services', { worktreePath: agent });
    expect(stopped.isError).toBe(false);
    expect(stopped.data).toEqual({ stopped: true });
  }, 60_000);
});
