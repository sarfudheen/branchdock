import path from 'node:path';
import type {
  PreparationStatus,
  ServiceStatus,
  Worktree,
  WorktreeEnvironmentStatus,
} from '@worktree-manager/core';

export interface ServiceView {
  name: string;
  directory: string;
  command: string;
  dependsOn: string[];
  runtime: ServiceStatus['runtime'];
  health: ServiceStatus['health'];
  healthy: boolean;
  port: number | null;
  portVariable: string;
  urls: string[];
  logFile: string;
  lastError: string | null;
}

export interface WorktreeView {
  path: string;
  branch: string | null;
  isMain: boolean;
  isDetached: boolean;
  isPrunable: boolean;
  preparationStatus: PreparationStatus;
  dependencyStrategy: string | null;
  dependencyRationale: string | null;
  lastError: string | null;
  services: ServiceView[];
  runningCount: number;
  serviceCount: number;
  stale: boolean;
  statusError: string | null;
}

export interface DashboardState {
  worktrees: WorktreeView[];
}

export interface LogView {
  worktreePath: string;
  serviceName: string;
  text: string;
  error: string | null;
}

export type TreeNode =
  | { kind: 'worktree'; view: WorktreeView }
  | { kind: 'info'; label: string; description: string; tooltip: string; icon: string }
  | { kind: 'service'; worktreePath: string; service: ServiceView };

export interface CommandTarget {
  worktreePath: string | undefined;
  serviceName: string | undefined;
}

export function buildWorktreeView(
  worktree: Worktree,
  status: WorktreeEnvironmentStatus | undefined,
  statusError: string | null = null,
): WorktreeView {
  const services: ServiceView[] = (status?.services ?? []).map((service) => ({
    name: service.name,
    directory: service.directory,
    command: service.command,
    dependsOn: service.dependsOn,
    runtime: service.runtime,
    health: service.health,
    healthy: service.healthy,
    port: service.port,
    portVariable: service.portVariable,
    urls: service.urls,
    logFile: service.logFile,
    lastError: service.lastError,
  }));
  const preparation = status?.preparation;
  return {
    path: worktree.path,
    branch: worktree.branch,
    isMain: worktree.isMain,
    isDetached: worktree.isDetached,
    isPrunable: worktree.isPrunable,
    preparationStatus: preparation?.status ?? 'discovered',
    dependencyStrategy: preparation?.dependencyStrategy ?? null,
    dependencyRationale: preparation?.dependencyRationale ?? null,
    lastError: preparation?.lastError ?? null,
    services,
    runningCount: services.filter((service) => service.runtime === 'running').length,
    serviceCount: services.length,
    stale: status?.stale ?? false,
    statusError,
  };
}

export function worktreeLabel(view: Pick<WorktreeView, 'branch' | 'path'>): string {
  return view.branch ?? path.basename(view.path);
}

function preparationIcon(view: WorktreeView): string {
  if (view.statusError !== null || view.preparationStatus === 'error') {
    return 'error';
  }
  if (view.preparationStatus === 'preparing') {
    return 'sync~spin';
  }
  if (view.preparationStatus === 'ready') {
    return 'pass';
  }
  return 'circle-outline';
}

export function worktreeIcon(view: WorktreeView): string {
  const icon = preparationIcon(view);
  if (icon === 'error') {
    return 'error';
  }
  if (view.isPrunable || view.stale) {
    return 'warning';
  }
  if (icon === 'pass' && view.runningCount > 0) {
    return 'pass-filled';
  }
  return icon;
}

export function worktreeDescription(view: WorktreeView): string {
  if (view.statusError !== null) {
    return `status error · ${view.preparationStatus}`;
  }
  const strategy = view.dependencyStrategy === null ? '' : ` · ${view.dependencyStrategy}`;
  const services = view.serviceCount === 0 ? '' : ` · ${view.runningCount}/${view.serviceCount} running`;
  return `${view.preparationStatus}${strategy}${services}`;
}

export function serviceIcon(service: ServiceView): string {
  if (service.runtime === 'running') {
    return service.healthy ? 'pass-filled' : 'warning';
  }
  if (service.runtime === 'failed') {
    return 'error';
  }
  if (service.runtime === 'starting' || service.runtime === 'stopping') {
    return 'sync~spin';
  }
  return 'circle-outline';
}

export function serviceDescription(service: ServiceView): string {
  const parts: string[] = [service.runtime];
  if (service.port !== null) {
    parts.push(`port ${service.port}`);
  }
  if (service.runtime === 'running') {
    parts.push(service.healthy ? 'healthy' : service.health);
  }
  return parts.join(' · ');
}

function portsDescription(services: readonly ServiceView[]): string {
  if (services.length === 0) {
    return 'none';
  }
  return services
    .map((service) => `${service.name}: ${service.port === null ? 'none' : String(service.port)}`)
    .join(', ');
}

export function treeChildren(view: WorktreeView): TreeNode[] {
  const nodes: TreeNode[] = [
    {
      kind: 'info',
      label: 'Preparation',
      description: view.preparationStatus,
      tooltip: view.lastError ?? `Preparation state: ${view.preparationStatus}`,
      icon: preparationIcon(view),
    },
    {
      kind: 'info',
      label: 'Dependencies',
      description: view.dependencyStrategy ?? 'not prepared',
      tooltip: view.dependencyRationale ?? 'The dependency strategy is chosen during prepare.',
      icon: 'package',
    },
  ];
  for (const service of view.services) {
    nodes.push({ kind: 'service', worktreePath: view.path, service });
  }
  nodes.push({
    kind: 'info',
    label: 'Ports',
    description: portsDescription(view.services),
    tooltip: 'Allocated ports for this worktree.',
    icon: 'plug',
  });
  return nodes;
}

/** Extracts the target path and service name from a tree node or string argument. */
export function commandTarget(arg: unknown): CommandTarget {
  if (typeof arg === 'string') {
    return { worktreePath: arg, serviceName: undefined };
  }
  if (typeof arg !== 'object' || arg === null) {
    return { worktreePath: undefined, serviceName: undefined };
  }
  const node = arg as Record<string, unknown>;
  if (node['kind'] === 'worktree') {
    const view = node['view'];
    if (typeof view === 'object' && view !== null) {
      const targetPath = (view as Record<string, unknown>)['path'];
      return {
        worktreePath: typeof targetPath === 'string' ? targetPath : undefined,
        serviceName: undefined,
      };
    }
  }
  if (node['kind'] === 'service') {
    const worktreePath = node['worktreePath'];
    const service = node['service'];
    let serviceName: unknown;
    if (typeof service === 'object' && service !== null) {
      serviceName = (service as Record<string, unknown>)['name'];
    }
    return {
      worktreePath: typeof worktreePath === 'string' ? worktreePath : undefined,
      serviceName: typeof serviceName === 'string' ? serviceName : undefined,
    };
  }
  return { worktreePath: undefined, serviceName: undefined };
}
