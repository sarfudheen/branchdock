/**
 * Minimal fake `vscode` module for extension tests. It records UI calls so
 * tests can assert command, tree, panel, and notification behavior without
 * launching VS Code.
 */

export interface QuickPickEntry {
  label: string;
  description?: string;
  value?: string;
  [key: string]: unknown;
}

type QuickPickHandler = (
  items: readonly QuickPickEntry[],
  options?: unknown,
) => QuickPickEntry | undefined | Promise<QuickPickEntry | undefined>;

export interface TreeViewRecord {
  id: string;
  provider: { getChildren(node?: unknown): unknown[]; getTreeItem(node: unknown): unknown };
  dispose(): void;
}

export interface MessageRecord {
  info: string[];
  warning: string[];
  error: string[];
}

export interface PanelRecord {
  viewType: string;
  title: string;
  column: number;
  options: unknown;
  visible: boolean;
  disposed: boolean;
  webview: {
    html: string;
    cspSource: string;
    messages: unknown[];
  };
  revealCalls: number;
  receive(message: unknown): void;
  dispose(): void;
}

export interface TerminalRecord {
  name: string;
  cwd?: string;
  shown: number;
  disposed: boolean;
  dispose(): void;
  show(preserveFocus?: boolean): void;
}

export const state = {
  messages: { info: [], warning: [], error: [] } as MessageRecord,
  openedUrls: [] as string[],
  outputLines: [] as string[],
  treeViews: [] as TreeViewRecord[],
  commands: new Map<string, (...args: unknown[]) => unknown>(),
  panels: [] as PanelRecord[],
  terminals: [] as TerminalRecord[],
};

let quickPickHandler: QuickPickHandler = () => undefined;

export function setQuickPickHandler(handler: QuickPickHandler): void {
  quickPickHandler = handler;
}

export function resetStub(): void {
  state.messages.info.length = 0;
  state.messages.warning.length = 0;
  state.messages.error.length = 0;
  state.openedUrls.length = 0;
  state.outputLines.length = 0;
  state.treeViews.length = 0;
  state.commands.clear();
  state.panels.length = 0;
  state.terminals.length = 0;
  quickPickHandler = () => undefined;
  workspace.workspaceFolders = [];
}

export async function executeCommand(id: string, ...args: unknown[]): Promise<unknown> {
  const handler = state.commands.get(id);
  if (handler === undefined) {
    throw new Error(`Command is not registered: ${id}`);
  }
  return handler(...args);
}

export class EventEmitter<T> {
  private readonly listeners = new Set<(value: T) => void>();
  readonly event = (listener: (value: T) => void): { dispose(): void } => {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  };

  fire(value: T): void {
    for (const listener of [...this.listeners]) {
      listener(value);
    }
  }

  dispose(): void {
    this.listeners.clear();
  }
}

export const ProgressLocation = { Notification: 15, Window: 10, SourceControl: 1 } as const;

export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 } as const;

export class TreeItem {
  label: string;
  collapsibleState: number;
  id?: string;
  description?: string;
  tooltip?: string;
  iconPath?: unknown;
  contextValue?: string;
  command?: { command: string; title: string; arguments?: unknown[] };

  constructor(label: string, collapsibleState: number = TreeItemCollapsibleState.None) {
    this.label = label;
    this.collapsibleState = collapsibleState;
  }
}

export class ThemeIcon {
  constructor(readonly id: string) {}
}

export const ViewColumn = { One: 1 } as const;

export const Uri = {
  parse(value: string) {
    return {
      scheme: value.split(':')[0] ?? '',
      fsPath: value,
      toString: () => value,
    };
  },
  file(value: string) {
    return {
      scheme: 'file',
      fsPath: value,
      toString: () => `file://${value}`,
    };
  },
};

function createPanel(
  viewType: string,
  title: string,
  column: number,
  options: unknown,
): PanelRecord {
  const receiveListeners = new Set<(message: unknown) => void>();
  const disposeListeners = new Set<() => void>();
  const panel: PanelRecord = {
    viewType,
    title,
    column,
    options,
    visible: true,
    disposed: false,
    revealCalls: 0,
    webview: {
      html: '',
      cspSource: 'vscode-webview://test',
      messages: [],
    },
    reveal() {
      panel.revealCalls += 1;
      panel.visible = true;
    },
    receive(message: unknown) {
      for (const listener of [...receiveListeners]) {
        listener(message);
      }
    },
    dispose() {
      if (panel.disposed) {
        return;
      }
      panel.disposed = true;
      for (const listener of [...disposeListeners]) {
        listener();
      }
      disposeListeners.clear();
      receiveListeners.clear();
    },
  };
  return Object.assign(panel, {
    onDidDispose(listener: () => void) {
      disposeListeners.add(listener);
      return {
        dispose: () => {
          disposeListeners.delete(listener);
        },
      };
    },
    webview: Object.assign(panel.webview, {
      onDidReceiveMessage(listener: (message: unknown) => void) {
        receiveListeners.add(listener);
        return {
          dispose: () => {
            receiveListeners.delete(listener);
          },
        };
      },
      postMessage(message: unknown) {
        panel.webview.messages.push(message);
        return Promise.resolve(true);
      },
    }),
  });
}

export const window = {
  createOutputChannel(name: string) {
    return {
      name,
      appendLine(line: string) {
        state.outputLines.push(line);
      },
      dispose() {
        // No-op.
      },
    };
  },
  createTreeView(id: string, options: { treeDataProvider: TreeViewRecord['provider'] }) {
    const record: TreeViewRecord = {
      id,
      provider: options.treeDataProvider,
      dispose() {
        const index = state.treeViews.indexOf(record);
        if (index >= 0) {
          state.treeViews.splice(index, 1);
        }
      },
    };
    state.treeViews.push(record);
    return record;
  },
  showInformationMessage(message: string, ...items: string[]) {
    state.messages.info.push(message);
    return Promise.resolve(items.length > 0 ? items[0] : undefined);
  },
  showWarningMessage(message: string, ...items: string[]) {
    state.messages.warning.push(message);
    return Promise.resolve(items.length > 0 ? items[0] : undefined);
  },
  showErrorMessage(message: string, ...items: string[]) {
    state.messages.error.push(message);
    return Promise.resolve(items.length > 0 ? items[0] : undefined);
  },
  withProgress<T>(_options: unknown, task: () => Promise<T> | T) {
    return Promise.resolve(task());
  },
  showQuickPick(items: readonly QuickPickEntry[], options?: unknown) {
    return Promise.resolve(quickPickHandler(items, options));
  },
  createWebviewPanel(viewType: string, title: string, column: number, options: unknown) {
    const panel = createPanel(viewType, title, column, options);
    state.panels.push(panel);
    return panel;
  },
  showTextDocument(doc: unknown) {
    return Promise.resolve(doc);
  },
  onDidCloseTerminal(_listener: (term: TerminalRecord) => void) {
    return { dispose() {} };
  },
  createTerminal(options: { name?: string; cwd?: string; pty?: { open?: () => void; close?: () => void } }) {
    const term: TerminalRecord = {
      name: options.name ?? 'terminal',
      cwd: options.cwd,
      shown: 0,
      disposed: false,
      show() {
        term.shown += 1;
      },
      dispose() {
        term.disposed = true;
        options.pty?.close?.();
      },
    };
    state.terminals.push(term);
    options.pty?.open?.();
    return term;
  },
};

export const workspace = {
  workspaceFolders: [] as { uri: { fsPath: string } }[] | undefined,
  openTextDocument(uri: unknown) {
    return Promise.resolve({ uri });
  },
  getConfiguration(_section?: string) {
    return {
      get<T>(_key: string, defaultValue: T): T {
        return defaultValue;
      },
    };
  },
};

export function setWorkspaceFolders(paths: readonly string[]): void {
  workspace.workspaceFolders = paths.map((folder) => ({ uri: { fsPath: folder } }));
}

export const env = {
  openExternal(uri: { toString(): string }) {
    state.openedUrls.push(uri.toString());
    return Promise.resolve(true);
  },
};

export const commands = {
  registerCommand(id: string, handler: (...args: unknown[]) => unknown) {
    state.commands.set(id, handler);
    return {
      dispose: () => {
        if (state.commands.get(id) === handler) {
          state.commands.delete(id);
        }
      },
    };
  },
  executeCommand(id: string, ...args: unknown[]) {
    return executeCommand(id, ...args);
  },
};
