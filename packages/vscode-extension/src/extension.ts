import * as vscode from 'vscode';
import { createEventBus, createWorktreeEnvironmentEngine } from '@worktree-manager/core';
import {
  WorktreeController,
  type ControllerHost,
  type ServiceChoice,
  type WorktreeChoice,
} from './controller.js';
import { DashboardPanel } from './dashboard.js';
import { createOutputLogger } from './logging.js';
import { commandTarget, type CommandTarget } from './model.js';
import { WorktreeTreeProvider } from './tree.js';

interface QuickPickEntry {
  label: string;
  description?: string;
  value: string;
}

async function pickQuick(
  items: QuickPickEntry[],
  placeHolder: string,
): Promise<string | undefined> {
  const picked = await vscode.window.showQuickPick(items, { placeHolder });
  return picked?.value;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel('Worktree Environment Manager');
  const events = createEventBus();
  const engine = createWorktreeEnvironmentEngine({
    logger: createOutputLogger(output),
    events,
  });

  let treeProvider: WorktreeTreeProvider;
  let dashboard: DashboardPanel;

  const host: ControllerHost = {
    notify(level, message) {
      if (level === 'info') {
        void vscode.window.showInformationMessage(message);
      } else if (level === 'warning') {
        void vscode.window.showWarningMessage(message);
      } else {
        void vscode.window.showErrorMessage(message);
      }
    },
    refreshTree() {
      treeProvider.refresh();
    },
    updateDashboard(state, logView) {
      dashboard.update(state, logView);
    },
    sendLogs(message) {
      dashboard.sendLogs(message);
    },
    async openExternal(url) {
      await vscode.env.openExternal(vscode.Uri.parse(url));
    },
    pickWorktree(choices) {
      return pickQuick(
        choices.map((choice: WorktreeChoice) => ({
          label: choice.label,
          description: choice.description,
          value: choice.path,
        })),
        'Select a worktree',
      );
    },
    pickService(choices) {
      return pickQuick(
        choices.map((choice: ServiceChoice) => ({
          label: choice.label,
          description: choice.description,
          value: choice.name,
        })),
        'Select a service',
      );
    },
    workspacePaths() {
      return (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    },
  };

  const controller = new WorktreeController(engine, host, { events });
  treeProvider = new WorktreeTreeProvider(controller);
  dashboard = new DashboardPanel(controller);
  const treeView = vscode.window.createTreeView('worktreeManager.worktrees', {
    treeDataProvider: treeProvider,
    showCollapseAll: true,
  });

  const openDashboard = (): void => {
    dashboard.show(controller.getDashboardState(), controller.getLogView());
  };

  const showLogs = async (target: CommandTarget): Promise<void> => {
    const selection = await controller.resolveLogTarget(target.worktreePath, target.serviceName);
    if (selection === undefined) {
      return;
    }
    openDashboard();
    await controller.watchLogs(selection.worktreePath, selection.serviceName);
  };

  const commandHandlers: [string, (...args: unknown[]) => unknown][] = [
    ['worktreeManager.discover', () => controller.discover()],
    ['worktreeManager.refresh', () => controller.discover()],
    ['worktreeManager.openDashboard', () => openDashboard()],
    ['worktreeManager.prepare', (arg) => controller.runPrepare(commandTarget(arg).worktreePath)],
    [
      'worktreeManager.prepareAndStart',
      (arg) => controller.runPrepareAndStart(commandTarget(arg).worktreePath),
    ],
    ['worktreeManager.start', (arg) => controller.runStart(commandTarget(arg).worktreePath)],
    ['worktreeManager.stop', (arg) => controller.runStop(commandTarget(arg).worktreePath)],
    ['worktreeManager.restart', (arg) => controller.runRestart(commandTarget(arg).worktreePath)],
    ['worktreeManager.showPorts', (arg) => controller.runShowPorts(commandTarget(arg).worktreePath)],
    [
      'worktreeManager.openApplication',
      (arg) => {
        const target = commandTarget(arg);
        return controller.runOpenApplication(target.worktreePath, target.serviceName);
      },
    ],
    ['worktreeManager.showLogs', (arg) => showLogs(commandTarget(arg))],
    ['worktreeManager.clean', () => controller.cleanStale()],
  ];

  const disposables: vscode.Disposable[] = [
    output,
    treeView,
    treeProvider,
    dashboard,
    { dispose: () => controller.dispose() },
  ];
  for (const [id, handler] of commandHandlers) {
    disposables.push(vscode.commands.registerCommand(id, handler));
  }
  context.subscriptions.push(...disposables);

  await controller.initialize();
}
