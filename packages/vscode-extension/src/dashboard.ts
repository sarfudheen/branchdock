import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { LogsMessage, WorktreeController } from './controller.js';
import type { DashboardState, LogView } from './model.js';
import { renderDashboardHtml } from './webview.js';

export class DashboardPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private panelDisposables: vscode.Disposable[] = [];

  constructor(private readonly controller: WorktreeController) {}

  show(state: DashboardState, logView: LogView | null): void {
    if (this.panel !== undefined) {
      this.panel.reveal(vscode.ViewColumn.One);
      this.update(state, logView);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'worktreeManager.dashboard',
      'Worktree Dashboard',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [],
      },
    );
    this.panel = panel;
    this.panelDisposables = [
      panel.onDidDispose(
        () => {
          this.panel = undefined;
          this.panelDisposables = [];
          this.controller.stopLogs();
        },
        undefined,
        [],
      ),
      panel.webview.onDidReceiveMessage(
        (message: unknown) => {
          void this.controller.handleDashboardMessage(message);
        },
        undefined,
        [],
      ),
    ];
    this.update(state, logView);
  }

  update(state: DashboardState, logView: LogView | null): void {
    if (this.panel === undefined) {
      return;
    }
    const nonce = randomBytes(16).toString('hex');
    this.panel.webview.html = renderDashboardHtml(
      state,
      { nonce, cspSource: this.panel.webview.cspSource },
      logView,
    );
  }

  sendLogs(message: LogsMessage): void {
    if (this.panel !== undefined) {
      void Promise.resolve(this.panel.webview.postMessage(message)).catch(() => undefined);
    }
  }

  dispose(): void {
    for (const disposable of this.panelDisposables) {
      disposable.dispose();
    }
    this.panelDisposables = [];
    this.panel?.dispose();
    this.panel = undefined;
  }
}
