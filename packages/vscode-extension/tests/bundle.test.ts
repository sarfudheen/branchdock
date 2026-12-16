import { promises as fs } from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestRepo } from '../../core/tests/integration/fixtures.js';
import * as stub from '../../../tests/vscode-stub.js';
import { createCleanupTracker } from './helpers.js';

const extensionDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundlePath = path.join(extensionDir, 'dist/extension.js');
const cleanup = createCleanupTracker();

afterEach(async () => {
  await cleanup.run();
  stub.resetStub();
});

describe('built VS Code extension bundle', () => {
  it('loads as CommonJS with Core bundled and activates against a workspace', async () => {
    await fs.access(bundlePath);
    const source = await fs.readFile(bundlePath, 'utf8');
    expect(source).not.toMatch(/require\(["']@worktree-manager\/core["']\)/);
    expect(source).toMatch(/require\(["']vscode["']\)/);

    const repo = cleanup.trackRepo(await createTestRepo());
    const agent = await repo.createWorktree('agent-bundle');
    cleanup.trackEngineStop(agent);
    stub.resetStub();
    stub.setWorkspaceFolders([repo.mainPath]);

    const moduleLoader = Module as unknown as {
      _load(request: string, parent: unknown, isMain: boolean): unknown;
    };
    const originalLoad = moduleLoader._load;
    moduleLoader._load = function patchedLoad(
      this: unknown,
      request: string,
      parent: unknown,
      isMain: boolean,
    ) {
      if (request === 'vscode') {
        return stub;
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    const subscriptions: { dispose(): void }[] = [];
    try {
      const require = createRequire(import.meta.url);
      const loaded = require(bundlePath) as {
        activate?: (context: unknown) => Promise<void>;
      };
      expect(typeof loaded.activate).toBe('function');
      await loaded.activate?.({ subscriptions });

      const view = stub.state.treeViews.find((item) => item.id === 'worktreeManager.worktrees');
      if (view === undefined) {
        throw new Error('Bundled activation did not register the tree view.');
      }
      const provider = view.provider as { getChildren(): unknown[] };
      const roots = provider.getChildren();
      expect(roots).toHaveLength(2);
      expect(stub.state.messages.error).toEqual([]);
    } finally {
      for (const subscription of subscriptions.splice(0)) {
        subscription.dispose();
      }
      moduleLoader._load = originalLoad;
    }
  }, 60_000);
});
