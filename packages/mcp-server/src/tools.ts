import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  isWorktreeManagerError,
  type EngineErrorDetails,
  type WorktreeEnvironmentEngine,
} from '@worktree-manager/core';
import { z } from 'zod';
import {
  PathNotAllowedError,
  resolveAllowedPath,
  type AllowedRoots,
} from './allowlist.js';

function toolSuccess(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
}

function toolFailure(code: string, message: string, details?: EngineErrorDetails): CallToolResult {
  const error = details === undefined ? { code, message } : { code, message, details };
  return { isError: true, content: [{ type: 'text', text: JSON.stringify(error) }] };
}

async function runTool(action: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return toolSuccess(await action());
  } catch (error) {
    if (isWorktreeManagerError(error) || error instanceof PathNotAllowedError) {
      return toolFailure(error.code, error.message, error.details);
    }
    const message = error instanceof Error ? error.message : String(error);
    return toolFailure('UNEXPECTED_ERROR', message);
  }
}

export function registerTools(
  server: McpServer,
  engine: WorktreeEnvironmentEngine,
  allowedRoots: AllowedRoots,
): void {
  const worktreePath = z
    .string()
    .min(1)
    .describe('Path to a registered Git worktree inside an allowed root.');
  const serviceNames = z
    .array(z.string().min(1))
    .min(1)
    .optional()
    .describe(
      'Service names to select. The engine adds dependencies automatically. Omit to select all services.',
    );

  server.registerTool(
    'list_worktrees',
    {
      description:
        'List Git worktrees for a repository and reconcile shared state. Accepts the repository root or any worktree path inside it.',
      inputSchema: z.object({
        repoPath: z
          .string()
          .min(1)
          .optional()
          .describe('Path inside the repository. Defaults to the server working directory.'),
      }),
    },
    async ({ repoPath }, extra) =>
      runTool(async () => {
        const resolved = await resolveAllowedPath(repoPath ?? process.cwd(), allowedRoots);
        return engine.discoverWorktrees(resolved, { signal: extra.signal });
      }),
  );

  server.registerTool(
    'prepare_worktree',
    {
      description:
        'Prepare dependencies, env files, ports, and service definitions for a worktree. Does not start services.',
      inputSchema: z.object({
        worktreePath,
        force: z
          .boolean()
          .optional()
          .describe('Replace existing dependencies and re-run dependency preparation.'),
      }),
    },
    async ({ worktreePath: targetPath, force }, extra) =>
      runTool(async () => {
        const resolved = await resolveAllowedPath(targetPath, allowedRoots);
        return engine.prepareWorktree(resolved, { force, signal: extra.signal });
      }),
  );

  server.registerTool(
    'prepare_and_start_worktree',
    {
      description:
        'Prepare a worktree and start its services in dependency order. A failed service does not hide healthy services; its dependents are blocked.',
      inputSchema: z.object({
        worktreePath,
        force: z
          .boolean()
          .optional()
          .describe('Replace existing dependencies and re-run dependency preparation.'),
        serviceNames,
      }),
    },
    async ({ worktreePath: targetPath, force, serviceNames: selected }, extra) =>
      runTool(async () => {
        const resolved = await resolveAllowedPath(targetPath, allowedRoots);
        return engine.prepareAndStart(resolved, {
          force,
          serviceNames: selected,
          signal: extra.signal,
        });
      }),
  );

  server.registerTool(
    'start_services',
    {
      description:
        'Start services for a prepared worktree and wait for readiness. Already running services are reported as already-running.',
      inputSchema: z.object({ worktreePath, serviceNames }),
    },
    async ({ worktreePath: targetPath, serviceNames: selected }, extra) =>
      runTool(async () => {
        const resolved = await resolveAllowedPath(targetPath, allowedRoots);
        return engine.startServices(resolved, selected, { signal: extra.signal });
      }),
  );

  server.registerTool(
    'stop_services',
    {
      description:
        'Stop services for a worktree in reverse dependency order. Selecting a service also stops its running dependents.',
      inputSchema: z.object({ worktreePath, serviceNames }),
    },
    async ({ worktreePath: targetPath, serviceNames: selected }, extra) =>
      runTool(async () => {
        const resolved = await resolveAllowedPath(targetPath, allowedRoots);
        await engine.stopServices(resolved, selected, { signal: extra.signal });
        return { stopped: true };
      }),
  );

  server.registerTool(
    'get_worktree_status',
    {
      description:
        'Get the preparation status, services, ports, and log paths for a worktree. Reconciles stale process records.',
      inputSchema: z.object({ worktreePath }),
    },
    async ({ worktreePath: targetPath }, extra) =>
      runTool(async () => {
        const resolved = await resolveAllowedPath(targetPath, allowedRoots);
        return engine.getStatus(resolved, { signal: extra.signal });
      }),
  );

  server.registerTool(
    'get_worktree_ports',
    {
      description: 'Get the persisted port allocations for a worktree.',
      inputSchema: z.object({ worktreePath }),
    },
    async ({ worktreePath: targetPath }, extra) =>
      runTool(async () => {
        const resolved = await resolveAllowedPath(targetPath, allowedRoots);
        return engine.getPorts(resolved, { signal: extra.signal });
      }),
  );

  server.registerTool(
    'get_service_logs',
    {
      description:
        'Read the tail of a service log file for a worktree. Returns at most the last tail lines (default 200).',
      inputSchema: z.object({
        worktreePath,
        serviceName: z.string().min(1).describe('Service name.'),
        tail: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Number of trailing lines to return.'),
      }),
    },
    async ({ worktreePath: targetPath, serviceName, tail }, extra) =>
      runTool(async () => {
        const resolved = await resolveAllowedPath(targetPath, allowedRoots);
        const logs = await engine.getServiceLogs(resolved, serviceName, {
          tail,
          signal: extra.signal,
        });
        return { service: serviceName, logs };
      }),
  );
}
