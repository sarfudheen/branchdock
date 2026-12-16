#!/usr/bin/env node
import { createWorktreeEnvironmentEngine } from '@branchdock/core';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadAllowedRoots } from './allowlist.js';
import { registerTools } from './tools.js';

async function main(): Promise<void> {
  const allowedRoots = await loadAllowedRoots(process.env.BRANCHDOCK_ALLOWED_ROOTS);
  const engine = createWorktreeEnvironmentEngine();
  const server = new McpServer({ name: 'bd-mcp', version: '0.1.0' });
  registerTools(server, engine, allowedRoots);
  await server.connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`bd-mcp: ${message}\n`);
  process.exitCode = 1;
});
