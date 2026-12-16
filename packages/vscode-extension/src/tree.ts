import * as vscode from 'vscode';
import type { WorktreeController } from './controller.js';
import {
  serviceDescription,
  serviceIcon,
  treeChildren,
  worktreeDescription,
  worktreeIcon,
  worktreeLabel,
  type ServiceView,
  type TreeNode,
  type WorktreeView,
} from './model.js';

function worktreeItem(view: WorktreeView): vscode.TreeItem {
  const item = new vscode.TreeItem(
    worktreeLabel(view),
    vscode.TreeItemCollapsibleState.Collapsed,
  );
  item.id = `worktree:${view.path}`;
  item.description = worktreeDescription(view);
  const strategy =
    view.dependencyStrategy === null ? '' : `\nDependency strategy: ${view.dependencyStrategy}`;
  const error = view.statusError ?? view.lastError;
  item.tooltip = `${view.path}\n${view.isMain ? 'Main worktree' : 'Linked worktree'}${strategy}${
    error === null ? '' : `\n${error}`
  }`;
  item.iconPath = new vscode.ThemeIcon(worktreeIcon(view));
  item.contextValue = 'worktree';
  return item;
}

function serviceItem(service: ServiceView): vscode.TreeItem {
  const item = new vscode.TreeItem(service.name, vscode.TreeItemCollapsibleState.None);
  item.description = serviceDescription(service);
  item.tooltip = `${service.name}\n${service.command}\nLog: ${service.logFile}${
    service.lastError === null ? '' : `\n${service.lastError}`
  }`;
  item.iconPath = new vscode.ThemeIcon(serviceIcon(service));
  item.contextValue = service.urls.length > 0 ? 'serviceWithUrl' : 'service';
  return item;
}

export class WorktreeTreeProvider implements vscode.TreeDataProvider<TreeNode> {
  private readonly changeEmitter = new vscode.EventEmitter<TreeNode | undefined>();
  readonly onDidChangeTreeData = this.changeEmitter.event;

  constructor(private readonly controller: WorktreeController) {}

  refresh(): void {
    this.changeEmitter.fire(undefined);
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }

  getTreeItem(node: TreeNode): vscode.TreeItem {
    if (node.kind === 'worktree') {
      return worktreeItem(node.view);
    }
    if (node.kind === 'service') {
      return serviceItem(node.service);
    }
    const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
    item.description = node.description;
    item.tooltip = node.tooltip;
    item.iconPath = new vscode.ThemeIcon(node.icon);
    item.contextValue = 'info';
    return item;
  }

  getChildren(node?: TreeNode): TreeNode[] {
    if (node === undefined) {
      return this.controller.getWorktreeNodes();
    }
    if (node.kind === 'worktree') {
      return treeChildren(node.view);
    }
    return [];
  }
}
