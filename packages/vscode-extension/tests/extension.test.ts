import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  httpGet,
  findFreePortBlock,
  createMainNodeModules,
  createTestRepo,
  writeCommitConfig,
} from '../../core/tests/integration/fixtures.js';
import { activate } from '../src/extension.js';
import * as stub from '../../../tests/vscode-stub.js';
import { createCleanupTracker, twoServiceConfig, waitFor } from './helpers.js';

const extensionDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cleanup = createCleanupTracker();

afterEach(async () => {
  await cleanup.run();
  stub.resetStub();
});

interface TestNode {
  kind: string;
  view?: { path: string; preparationStatus: string };
  service?: { name: string };
  label?: string;
}

interface TestTreeItem {
  label: string;
  description?: string;
  iconPath?: { id?: string };
  contextValue?: string;
}

function createContext(): {
  context: { subscriptions: { dispose(): void }[] };
  dispose(): void;
} {
  const context = { subscriptions: [] as { dispose(): void }[] };
  return {
    context,
    dispose() {
      for (const subscription of context.subscriptions.splice(0)) {
        subscription.dispose();
      }
    },
  };
}

function providerOf(): {
  getChildren(node?: unknown): TestNode[];
  getTreeItem(node: unknown): TestTreeItem;
} {
  const view = stub.state.treeViews.find((item) => item.id === 'branchdock.worktrees');
  if (view === undefined) {
    throw new Error('Tree view is not registered.');
  }
  return view.provider as unknown as {
    getChildren(node?: unknown): TestNode[];
    getTreeItem(node: unknown): TestTreeItem;
  };
}

function nodeLabel(node: TestNode): string {
  if (node.kind === 'info') {
    return node.label ?? '';
  }
  if (node.kind === 'service') {
    return node.service?.name ?? '';
  }
  return node.view?.path ?? '';
}

function findAgentNode(agent: string): TestNode {
  const node = providerOf()
    .getChildren()
    .find((item) => item.kind === 'worktree' && item.view?.path === agent);
  if (node === undefined) {
    throw new Error(`Worktree node not found: ${agent}`);
  }
  return node;
}

describe('VS Code extension activation', () => {
  it('registers every contributed command, the tree view, and its icon', async () => {
    const manifestRaw = await fs.readFile(path.join(extensionDir, 'package.json'), 'utf8');
    const manifest = JSON.parse(manifestRaw) as {
      contributes: {
        commands: { command: string }[];
        views: Record<string, { id: string }[]>;
        viewsContainers: { activitybar: { icon: string }[] };
      };
    };
    await fs.access(path.join(extensionDir, manifest.contributes.viewsContainers.activitybar[0]!.icon));
    const { context, dispose } = createContext();
    await activate(context as unknown as Parameters<typeof activate>[0]);

    const view = stub.state.treeViews.find((item) => item.id === 'branchdock.worktrees');
    expect(view).toBeDefined();
    expect(providerOf().getChildren()).toEqual([]);
    for (const contributed of manifest.contributes.commands) {
      expect(stub.state.commands.has(contributed.command)).toBe(true);
    }
    expect(
      manifest.contributes.views['branchdock']?.map((item) => item.id),
    ).toContain('branchdock.worktrees');
    dispose();
    expect(stub.state.commands.size).toBe(0);
  });

  it('runs prepare, start, logs, dashboard actions, clean, and stop through VS Code commands', async () => {
    const base = await findFreePortBlock(20);
    const repo = cleanup.trackRepo(await createTestRepo());
    await writeCommitConfig(repo, twoServiceConfig(base));
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-a');
    const removedAgent = await repo.createWorktree('agent-b');
    cleanup.trackEngineStop(agent);
    cleanup.trackEngineStop(removedAgent);
    stub.setWorkspaceFolders([repo.mainPath]);
    const { context, dispose } = createContext();
    await activate(context as unknown as Parameters<typeof activate>[0]);

    const roots = providerOf().getChildren();
    expect(roots.filter((node) => node.kind === 'worktree')).toHaveLength(3);
    const initialAgentNode = findAgentNode(agent);
    const initialItem = providerOf().getTreeItem(initialAgentNode);
    expect(initialItem.label).toBe('feature/agent-a');
    expect(initialItem.description).toContain('not started');
    expect(initialItem.iconPath?.id).toBe('circle-outline');
    expect(initialItem.contextValue).toBe('worktreeIdle');

    stub.setQuickPickHandler((items) => items.find((item) => item.value === agent));
    await stub.executeCommand('branchdock.prepare');
    expect(stub.state.messages.info.some((message) => message.includes('Prepared feature/agent'))).toBe(
      true,
    );
    let agentNode = findAgentNode(agent);
    expect(agentNode.view?.preparationStatus).toBe('ready');
    let children = providerOf().getChildren(agentNode);
    expect(children.map(nodeLabel)).toEqual(['web', 'api']);
    const stoppedWeb = children.find((node) => node.kind === 'service' && node.service?.name === 'web');
    if (stoppedWeb === undefined) {
      throw new Error('Web service node is missing.');
    }
    const stoppedWebItem = providerOf().getTreeItem(stoppedWeb);
    expect(stoppedWebItem.description).toBe(`stopped · port ${base}`);
    expect(stoppedWebItem.contextValue).toBe('serviceStoppedWithUrl');

    await stub.executeCommand('branchdock.prepareAndStart', findAgentNode(agent));
    expect(
      stub.state.messages.info.some((message) => message.includes('Prepared and started feature/agent')),
    ).toBe(true);
    expect((await httpGet(base, '/health')).status).toBe(200);
    const runningAgentNode = findAgentNode(agent);
    expect(providerOf().getTreeItem(runningAgentNode).contextValue).toBe('worktreeRunning');
    children = providerOf().getChildren(runningAgentNode);
    const runningWeb = children.find((node) => node.kind === 'service' && node.service?.name === 'web');
    if (runningWeb === undefined) {
      throw new Error('Web service node is missing after start.');
    }
    const runningWebItem = providerOf().getTreeItem(runningWeb);
    expect(runningWebItem.description).toBe(`port ${base} · healthy`);
    expect(runningWebItem.iconPath?.id).toBe('pass-filled');
    expect(runningWebItem.contextValue).toBe('serviceRunningWithUrl');

    await stub.executeCommand('branchdock.showPorts', findAgentNode(agent));
    expect(
      stub.state.messages.info.some(
        (message) => message.includes(`web: ${base} (http://localhost:${base})`),
      ),
    ).toBe(true);

    await stub.executeCommand('branchdock.openApplication', runningWeb);
    expect(stub.state.openedUrls).toContain(`http://localhost:${base}`);

    await stub.executeCommand('branchdock.showLogs', runningWeb);
    const panel = stub.state.panels[0];
    if (panel === undefined) {
      throw new Error('Dashboard panel was not created.');
    }
    expect(panel.viewType).toBe('branchdock.dashboard');
    expect(panel.webview.html).toContain('data-action="prepare"');
    expect(panel.webview.html).toContain(agent);
    await waitFor(() =>
      panel.webview.messages.some(
        (message) =>
          (message as { type?: string; logs?: string }).type === 'logs' &&
          ((message as { logs?: string }).logs ?? '').includes('READY web'),
      ),
    );

    panel.receive({ type: 'action', action: 'stop', worktreePath: agent });
    await waitFor(
      async () => {
        try {
          await httpGet(base, '/health');
          return false;
        } catch {
          return stub.state.messages.info.some((message) =>
            message.includes('Stopped services for feature/agent'),
          );
        }
      },
      30_000,
    );
    expect(
      stub.state.messages.info.some((message) => message.includes('Stopped services for feature/agent')),
    ).toBe(true);

    await stub.executeCommand('branchdock.start', findAgentNode(agent));
    expect((await httpGet(base, '/health')).status).toBe(200);
    expect(
      stub.state.messages.info.some((message) => message === 'Started 2 service(s) for feature/agent-a.'),
    ).toBe(true);

    await stub.executeCommand('branchdock.stop', findAgentNode(agent));
    await expect(httpGet(base, '/health')).rejects.toThrow();

    await repo.git(['worktree', 'remove', '--force', removedAgent]);
    await stub.executeCommand('branchdock.clean');
    expect(
      stub.state.messages.info.some((message) => message.includes('Cleaned 1 stale worktree')),
    ).toBe(true);
    expect(
      providerOf()
        .getChildren()
        .filter((node) => node.kind === 'worktree')
        .map((node) => node.view?.path),
    ).toEqual(expect.arrayContaining([repo.mainPath, agent]));
    expect(
      providerOf()
        .getChildren()
        .filter((node) => node.kind === 'worktree'),
    ).toHaveLength(2);

    expect(stub.state.messages.error).toEqual([]);
    dispose();
  }, 180_000);

  it('picks up updated commands in .branchdock.json when starting without re-preparing', async () => {
    const base = await findFreePortBlock(20);
    const repo = cleanup.trackRepo(await createTestRepo());
    const initialConfig = twoServiceConfig(base) as {
      services: Array<{ name: string; command: string }>;
    };
    const webConfig = initialConfig.services.find((service) => service.name === 'web');
    if (webConfig !== undefined) {
      webConfig.command = 'node -e "process.exit(1)"';
    }
    await writeCommitConfig(repo, initialConfig);
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-edit');
    cleanup.trackEngineStop(agent);
    stub.setWorkspaceFolders([repo.mainPath]);
    const { context, dispose } = createContext();
    await activate(context as unknown as Parameters<typeof activate>[0]);

    await stub.executeCommand('branchdock.prepare', findAgentNode(agent));
    const webNodeBefore = providerOf()
      .getChildren(findAgentNode(agent))
      .find((node) => node.kind === 'service' && node.service?.name === 'web');
    if (webNodeBefore === undefined) {
      throw new Error('Web service node is missing.');
    }
    await stub.executeCommand('branchdock.start', webNodeBefore);
    await expect(httpGet(base, '/health')).rejects.toThrow();

    await fs.writeFile(
      path.join(agent, '.branchdock.json'),
      JSON.stringify(twoServiceConfig(base), null, 2),
      'utf8',
    );
    await stub.executeCommand('branchdock.start', webNodeBefore);
    expect((await httpGet(base, '/health')).status).toBe(200);
    await stub.executeCommand('branchdock.stop', findAgentNode(agent));
    dispose();
  }, 180_000);
});
