import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolvePortRangeKey, resolveServiceDefinitions } from '../../src/configuration/services.js';
import { WorktreeManagerError } from '../../src/errors.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function makeWorkspace(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wtm-services-'));
  tempDirs.push(root);
  await fs.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'root-app',
      private: true,
      workspaces: ['packages/*'],
      scripts: { dev: 'vite', start: 'node server.js' },
    }),
  );
  await fs.mkdir(path.join(root, 'packages', 'web'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'packages', 'web', 'package.json'),
    JSON.stringify({ name: '@app/web', scripts: { dev: 'vite --host', serve: 'http-server' } }),
  );
  await fs.mkdir(path.join(root, 'packages', 'docs'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'packages', 'docs', 'package.json'),
    JSON.stringify({ name: '@app/docs', scripts: { storybook: 'storybook dev' } }),
  );
  return root;
}

describe('resolveServiceDefinitions', () => {
  it('returns explicit config services with copied fields', async () => {
    const root = await makeWorkspace();
    const definitions = await resolveServiceDefinitions(
      {
        services: [
          {
            name: 'api',
            directory: 'services/api',
            command: 'node index.js',
            portVariable: 'API_PORT',
            portRange: 'backend',
            dependsOn: [],
            healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 5000 },
            env: { NODE_ENV: 'development' },
          },
        ],
      } as Parameters<typeof resolveServiceDefinitions>[0],
      root,
      'npm',
    );
    expect(definitions).toEqual([
      {
        name: 'api',
        directory: 'services/api',
        command: 'node index.js',
        portVariable: 'API_PORT',
        portRange: 'backend',
        dependsOn: [],
        healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 5000 },
        env: { NODE_ENV: 'development' },
        source: 'config',
      },
    ]);
  });

  it('auto-discovers root and workspace scripts in a stable order', async () => {
    const root = await makeWorkspace();
    const definitions = await resolveServiceDefinitions(
      { services: [] } as unknown as Parameters<typeof resolveServiceDefinitions>[0],
      root,
      'pnpm',
    );
    expect(definitions.map((definition) => ({
      name: definition.name,
      directory: definition.directory,
      command: definition.command,
      portVariable: definition.portVariable,
      source: definition.source,
    }))).toEqual([
      { name: 'dev', directory: '.', command: 'pnpm run dev', portVariable: 'PORT', source: 'package-json' },
      { name: 'start', directory: '.', command: 'pnpm run start', portVariable: 'PORT', source: 'package-json' },
      { name: 'docs-storybook', directory: 'packages/docs', command: 'pnpm run storybook', portVariable: 'PORT', source: 'package-json' },
      { name: 'web-dev', directory: 'packages/web', command: 'pnpm run dev', portVariable: 'PORT', source: 'package-json' },
      { name: 'web-serve', directory: 'packages/web', command: 'pnpm run serve', portVariable: 'PORT', source: 'package-json' },
    ]);
    expect(definitions.every((definition) => definition.healthCheck === null)).toBe(true);
    expect(definitions.every((definition) => definition.dependsOn.length === 0)).toBe(true);
  });

  it('resolves port range keys with explicit, service-name, and default precedence', () => {
    const ranges = { frontend: [1, 2], backend: [3, 4], default: [5, 6] } as const;
    expect(resolvePortRangeKey('web', 'backend', ranges)).toBe('backend');
    expect(resolvePortRangeKey('frontend', undefined, ranges)).toBe('frontend');
    expect(resolvePortRangeKey('worker', undefined, ranges)).toBe('default');
    expect(() => resolvePortRangeKey('web', 'missing', ranges)).toThrow(WorktreeManagerError);
    expect(() => resolvePortRangeKey('worker', undefined, { frontend: [1, 2] } as const)).toThrow(
      /no portRange/,
    );
  });

  it('falls back to scanning sub-directory package.json scripts when root has no workspaces or scripts', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bd-subdirs-'));
    tempDirs.push(root);
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'mono', private: true }));
    await fs.mkdir(path.join(root, 'backend'), { recursive: true });
    await fs.writeFile(
      path.join(root, 'backend', 'package.json'),
      JSON.stringify({ name: 'backend', scripts: { dev: 'tsx watch src/index.ts' } }),
    );
    await fs.mkdir(path.join(root, 'frontend'), { recursive: true });
    await fs.writeFile(
      path.join(root, 'frontend', 'package.json'),
      JSON.stringify({ name: 'frontend', scripts: { dev: 'vite' } }),
    );

    const definitions = await resolveServiceDefinitions(
      { services: [] } as unknown as Parameters<typeof resolveServiceDefinitions>[0],
      root,
      'npm',
    );
    expect(definitions.map((d) => ({ name: d.name, directory: d.directory, command: d.command }))).toEqual([
      { name: 'backend-dev', directory: 'backend', command: 'npm run dev' },
      { name: 'frontend-dev', directory: 'frontend', command: 'npm run dev' },
    ]);
  });
});
