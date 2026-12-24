import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'tsup';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function packageDependencies(packageDir: string): Promise<string[]> {
  const raw = await fs.readFile(path.join(packageDir, 'package.json'), 'utf8');
  const parsed = JSON.parse(raw) as { dependencies?: Record<string, string> };
  return Object.keys(parsed.dependencies ?? {});
}

const toPosix = (targetPath: string): string => targetPath.replace(/\\/g, '/');

/**
 * Builds the runtime artifacts that end-to-end tests use:
 * Core (ESM + CJS), CLI (ESM), MCP server (ESM), and the VS Code extension
 * (CommonJS bundle with Core bundled in). Package dependencies stay external
 * for the Node clients so each package resolves them from its own node_modules.
 * Declarations are not cleaned so `pnpm typecheck` output stays in place.
 */
export default async function setup(): Promise<void> {
  const coreDir = path.join(repoRoot, 'packages', 'core');
  await build({
    entry: [toPosix(path.join(coreDir, 'src', 'index.ts'))],
    outDir: toPosix(path.join(coreDir, 'dist')),
    format: ['esm', 'cjs'],
    sourcemap: true,
    silent: true,
    external: await packageDependencies(coreDir),
  });

  for (const name of ['cli', 'mcp-server']) {
    const packageDir = path.join(repoRoot, 'packages', name);
    await build({
      entry: [toPosix(path.join(packageDir, 'src', 'index.ts'))],
      outDir: toPosix(path.join(packageDir, 'dist')),
      format: ['esm'],
      sourcemap: true,
      silent: true,
      external: await packageDependencies(packageDir),
    });
  }

  const extensionDir = path.join(repoRoot, 'packages', 'vscode-extension');
  await build({
    entry: [toPosix(path.join(extensionDir, 'src', 'extension.ts'))],
    outDir: toPosix(path.join(extensionDir, 'dist')),
    format: ['cjs'],
    platform: 'node',
    target: 'node22',
    sourcemap: true,
    silent: true,
    external: ['vscode'],
    noExternal: [/^(?!vscode$).+/],
  });
}
