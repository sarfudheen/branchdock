#!/usr/bin/env node
import { createWorktreeEnvironmentEngine } from '@worktree-manager/core';
import { runCli } from './program.js';

async function main(): Promise<void> {
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  const engine = createWorktreeEnvironmentEngine();
  process.exitCode = await runCli(process.argv.slice(2), {
    engine,
    signal: controller.signal,
  });
}

void main();
