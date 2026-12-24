import * as vscode from 'vscode';
import { createEventBus, createWorktreeEnvironmentEngine } from '@branchdock/core';
import {
  WorktreeController,
  type ControllerHost,
  type ServiceChoice,
  type WorktreeChoice,
} from './controller.js';
import { DashboardPanel } from './dashboard.js';
import { createOutputLogger } from './logging.js';
import { commandServiceNames, commandTarget, type CommandTarget } from './model.js';
import { ServiceTerminalManager } from './terminal.js';
import { WorktreeTreeProvider } from './tree.js';

interface QuickPickEntry {
  label: string;
  description?: string;
  value: string;
  picked?: boolean;
}

async function pickQuick(
  items: QuickPickEntry[],
  placeHolder: string,
): Promise<string | undefined> {
  const picked = await vscode.window.showQuickPick(items, { placeHolder });
  return picked?.value;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel('Branchdock');
  const events = createEventBus();
  const engine = createWorktreeEnvironmentEngine({
    logger: createOutputLogger(output),
    events,
  });

  let treeProvider: WorktreeTreeProvider;
  let dashboard: DashboardPanel;
  const terminals = new ServiceTerminalManager(engine);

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
    async chooseAction(level, message, actions) {
      if (level === 'warning') {
        return vscode.window.showWarningMessage(message, ...actions);
      }
      return vscode.window.showErrorMessage(message, ...actions);
    },
    withProgress(title, task) {
      return Promise.resolve(
        vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title, cancellable: false },
          () => task(),
        ),
      );
    },
    async openFile(filePath) {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
      await vscode.window.showTextDocument(doc);
    },
    async openServiceTerminal(worktreePath, serviceName, label, port, preserveFocus) {
      await terminals.openServiceTerminal(worktreePath, serviceName, label, port, preserveFocus);
    },
    openWorktreeTerminal(worktreePath, label) {
      terminals.openWorktreeShell(worktreePath, label);
    },
    shouldOpenTerminalOnStart() {
      return vscode.workspace.getConfiguration('branchdock').get<boolean>('openTerminalOnStart', true);
    },
    refreshTree() {
      treeProvider.refresh();
    },
    openDashboard() {
      dashboard.show(controller.getDashboardState(), controller.getLogView());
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
    async copyText(text) {
      await vscode.env.clipboard.writeText(text);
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
    async pickServices(choices, title) {
      const picked = await vscode.window.showQuickPick(
        choices.map((choice: ServiceChoice) => ({
          label: choice.label,
          description: choice.description,
          value: choice.name,
          picked: choice.picked ?? false,
        })),
        {
          canPickMany: true,
          placeHolder: title ?? 'Select services to start (saved as My Stack)',
        },
      );
      return picked?.map((item) => item.value);
    },
    pickOption(choices, title) {
      return pickQuick(choices, title ?? 'Select an option');
    },
    async promptInput(prompt, value, placeHolder) {
      return vscode.window.showInputBox({
        prompt,
        value,
        ...(placeHolder === undefined ? {} : { placeHolder }),
      });
    },
    workspacePaths() {
      return (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    },
  };

  const controller = new WorktreeController(engine, host, { events });
  treeProvider = new WorktreeTreeProvider(controller);
  dashboard = new DashboardPanel(controller);
  const treeView = vscode.window.createTreeView('branchdock.worktrees', {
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
    ['branchdock.discover', () => controller.discover()],
    ['branchdock.refresh', () => controller.discover()],
    ['branchdock.openDashboard', () => openDashboard()],
    ['branchdock.prepare', (arg) => controller.runPrepare(commandTarget(arg).worktreePath)],
    [
      'branchdock.prepareAndStart',
      (arg) => controller.runPrepareAndStart(commandTarget(arg).worktreePath),
    ],
    ['branchdock.start', (arg) => controller.runStart(commandTarget(arg).worktreePath, commandServiceNames(arg))],
    ['branchdock.stop', (arg) => controller.runStop(commandTarget(arg).worktreePath, commandServiceNames(arg))],
    ['branchdock.restart', (arg) => controller.runRestart(commandTarget(arg).worktreePath, commandServiceNames(arg))],
    ['branchdock.toggleGrouping', () => controller.toggleGrouping()],
    ['branchdock.showPorts', (arg) => controller.runShowPorts(commandTarget(arg).worktreePath)],
    [
      'branchdock.openApplication',
      (arg) => {
        const target = commandTarget(arg);
        return controller.runOpenApplication(target.worktreePath, target.serviceName);
      },
    ],
    ['branchdock.showLogs', (arg) => showLogs(commandTarget(arg))],
    [
      'branchdock.openTerminal',
      (arg) => {
        const target = commandTarget(arg);
        return controller.runOpenTerminal(target.worktreePath, target.serviceName);
      },
    ],
    [
      'branchdock.openWorktreeTerminal',
      (arg) => controller.runOpenWorktreeTerminal(commandTarget(arg).worktreePath),
    ],
    ['branchdock.clean', () => controller.cleanStale()],
    ['branchdock.createConfig', (arg) => controller.runCreateConfig(commandTarget(arg).worktreePath)],
    ['branchdock.setupWizard', (arg) => controller.runSetupWizard(commandTarget(arg).worktreePath)],
  ];

  const disposables: vscode.Disposable[] = [
    output,
    treeView,
    treeProvider,
    dashboard,
    terminals,
    { dispose: () => controller.dispose() },
  ];
  for (const [id, handler] of commandHandlers) {
    disposables.push(vscode.commands.registerCommand(id, handler));
  }
  context.subscriptions.push(...disposables);

  await controller.initialize();
}
