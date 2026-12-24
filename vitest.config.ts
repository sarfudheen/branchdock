import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    // VS Code extension tests run against a fake host instead of VS Code.
    alias: {
      vscode: path.join(rootDir, 'tests/vscode-stub.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['packages/*/tests/**/*.test.ts', 'packages/*/src/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Builds the Core, CLI, MCP server, and extension dist files used by end-to-end tests.
    globalSetup: ['./tests/global-setup.ts'],
    // Integration tests create real Git repositories and detached processes.
    pool: 'forks',
    fileParallelism: true,
    ...(process.platform === 'win32' ? { maxWorkers: 2 } : {}),
  },
});
