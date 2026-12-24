import * as vscode from 'vscode';
import type { WorktreeController } from './controller.js';
import {
  groupDescription,
  groupIcon,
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
    view.isCurrent || view.runningCount > 0
      ? vscode.TreeItemCollapsibleState.Expanded
      : vscode.TreeItemCollapsibleState.Collapsed,
  );
  item.id = `worktree:${view.path}`;
  item.description = worktreeDescription(view);
  const strategy =
    view.dependencyStrategy === null ? '' : `\nDependencies: ${view.dependencyStrategy}`;
  const ports =
    view.services.length === 0
      ? ''
      : `\nPorts: ${view.services
          .map((service) => `${service.name}:${service.port === null ? 'none' : String(service.port)}`)
          .join(', ')}`;
  const error = view.statusError ?? view.lastError;
  item.tooltip = `${view.path}\n${view.isMain ? 'Main worktree' : 'Linked worktree'} · ${view.preparationStatus}${strategy}${ports}${
    error === null ? '' : `\n${error}`
  }`;
  item.iconPath = new vscode.ThemeIcon(worktreeIcon(view));
  item.contextValue = view.runningCount > 0 ? 'worktreeRunning' : 'worktreeIdle';
  return item;
}

function serviceContextValue(service: ServiceView): string {
  const state =
    service.runtime === 'running' || service.runtime === 'starting' ? 'Running' : 'Stopped';
  const urlSuffix = service.urls.length > 0 ? 'WithUrl' : '';
  return `service${state}${urlSuffix}`;
}

function serviceItem(service: ServiceView): vscode.TreeItem {
  const item = new vscode.TreeItem(service.name, vscode.TreeItemCollapsibleState.None);
  item.description = serviceDescription(service);
  item.tooltip = `${service.name}\n${service.command}\nLog: ${service.logFile}${
    service.lastError === null ? '' : `\n${service.lastError}`
  }`;
  item.iconPath = new vscode.ThemeIcon(serviceIcon(service));
  item.contextValue = serviceContextValue(service);
  return item;
}

function groupItem(
  worktreePath: string,
  group: string,
  services: readonly ServiceView[],
): vscode.TreeItem {
  const item = new vscode.TreeItem(group, vscode.TreeItemCollapsibleState.Collapsed);
  item.id = `group:${worktreePath}:${group}`;
  item.description = groupDescription(services);
  item.tooltip = `${group}\n${services.map((service) => service.name).join(', ')}`;
  item.iconPath = new vscode.ThemeIcon(groupIcon(services));
  const active = services.some(
    (service) => service.runtime === 'running' || service.runtime === 'starting',
  );
  item.contextValue = active ? 'serviceGroupRunning' : 'serviceGroupIdle';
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
    if (node.kind === 'serviceGroup') {
      return groupItem(node.worktreePath, node.group, node.services);
    }
    if (node.kind === 'service') {
      return serviceItem(node.service);
    }
    const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
    item.description = node.description;
    item.tooltip = node.tooltip;
    item.iconPath = new vscode.ThemeIcon(node.icon);
    item.contextValue = 'info';
    if (node.commandId !== undefined) {
      item.command = {
        command: node.commandId,
        title: node.label,
        ...(node.commandArgs === undefined ? {} : { arguments: node.commandArgs }),
      };
    }
    return item;
  }

  getChildren(node?: TreeNode): TreeNode[] {
    if (node === undefined) {
      return this.controller.getWorktreeNodes();
    }
    if (node.kind === 'worktree') {
      return treeChildren(node.view, this.controller.getGroupingMode());
    }
    if (node.kind === 'serviceGroup') {
      return node.services.map((service) => ({
        kind: 'service' as const,
        worktreePath: node.worktreePath,
        service,
      }));
    }
    return [];
  }
}
