import path from 'node:path';
import type {
  PreparationStatus,
  ServiceStatus,
  Worktree,
  WorktreeEnvironmentStatus,
} from '@branchdock/core';

export interface ServiceView {
  name: string;
  group?: string;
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
  isCurrent?: boolean;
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

export interface SetupWizardCandidate {
  name: string;
  group?: string;
  directory: string;
  command: string;
  portVariable: string;
  portRange?: string;
  dependsOn: string[];
  selected: boolean;
}

export interface SetupWizardState {
  worktreePath: string;
  worktreeLabel: string;
  configPath: string;
  dependencyStrategy: 'auto' | 'symlink' | 'cached-install' | 'install';
  hasExistingNodeModules: boolean;
  candidates: SetupWizardCandidate[];
}

export interface DashboardState {
  worktrees: WorktreeView[];
  groupingMode?: ServiceGroupingMode;
  pinnedServices?: string[];
  selectedWorktreePath?: string;
  wizard?: SetupWizardState | null;
}

export type ServiceGroupingMode = 'auto' | 'configured' | 'none';

export interface LogView {
  worktreePath: string;
  serviceName: string;
  text: string;
  error: string | null;
}

export type TreeNode =
  | { kind: 'worktree'; view: WorktreeView }
  | {
      kind: 'serviceGroup';
      worktreePath: string;
      group: string;
      services: ServiceView[];
    }
  | {
      kind: 'info';
      label: string;
      description: string;
      tooltip: string;
      icon: string;
      commandId?: string;
      commandArgs?: unknown[];
    }
  | { kind: 'service'; worktreePath: string; service: ServiceView };

export interface CommandTarget {
  worktreePath: string | undefined;
  serviceName: string | undefined;
}

export function buildWorktreeView(
  worktree: Worktree,
  status: WorktreeEnvironmentStatus | undefined,
  statusError: string | null = null,
  isCurrent = false,
): WorktreeView {
  const services: ServiceView[] = (status?.services ?? []).map((service) => ({
    name: service.name,
    ...(service.group === undefined ? {} : { group: service.group }),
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
    ...(isCurrent ? { isCurrent: true } : {}),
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
  const currentTag = view.isCurrent ? ' · current' : '';
  if (view.statusError !== null) {
    return `status error · ${view.preparationStatus}${currentTag}`;
  }
  if (view.isPrunable) {
    return `missing folder${currentTag}`;
  }
  if (view.preparationStatus === 'discovered') {
    return `not started${currentTag}`;
  }
  if (view.serviceCount > 0) {
    return `${view.runningCount}/${view.serviceCount} running${currentTag}`;
  }
  if (view.preparationStatus === 'ready') {
    return `no services${currentTag}`;
  }
  return `${view.preparationStatus}${currentTag}`;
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
  if (service.runtime === 'running') {
    const health = service.healthy ? 'healthy' : service.health;
    return service.port !== null ? `port ${service.port} · ${health}` : health;
  }
  const parts: string[] = [service.runtime];
  if (service.port !== null) {
    parts.push(`port ${service.port}`);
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

const SCRIPT_SUFFIXES = ['-dev', '-start', '-serve', '-storybook'] as const;

function inferAutoGroup(service: ServiceView): string | undefined {
  if (service.directory !== '.') {
    const normalized = service.directory.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const top = normalized.split('/')[0];
    if (top !== undefined && top.length > 0 && top !== '.') {
      return top;
    }
  }
  const hyphenIndex = service.name.indexOf('-');
  if (hyphenIndex > 0) {
    const prefix = service.name.slice(0, hyphenIndex);
    // Group common multi-part prefixes like "mcp-github-dev" -> "mcp".
    if (service.name.indexOf('-', hyphenIndex + 1) > hyphenIndex) {
      return prefix;
    }
    for (const suffix of SCRIPT_SUFFIXES) {
      if (service.name.endsWith(suffix) && service.name.length > suffix.length) {
        return service.name.slice(0, service.name.length - suffix.length);
      }
    }
  }
  return undefined;
}

export interface GroupedServiceItem {
  kind: 'group' | 'service';
  group?: string;
  services: ServiceView[];
}

export function groupServices(
  services: readonly ServiceView[],
  mode: ServiceGroupingMode = 'auto',
): GroupedServiceItem[] {
  if (mode === 'none' || services.length === 0) {
    return services.map((service) => ({ kind: 'service', services: [service] }));
  }

  const candidateOf = (service: ServiceView): { name: string; explicit: boolean } | undefined => {
    if (service.group !== undefined) {
      return { name: service.group, explicit: true };
    }
    if (mode === 'configured') {
      return undefined;
    }
    const inferred = inferAutoGroup(service);
    return inferred === undefined ? undefined : { name: inferred, explicit: false };
  };

  const counts = new Map<string, number>();
  for (const service of services) {
    const candidate = candidateOf(service);
    if (candidate !== undefined) {
      counts.set(candidate.name, (counts.get(candidate.name) ?? 0) + 1);
    }
  }

  const items: GroupedServiceItem[] = [];
  const buckets = new Map<string, ServiceView[]>();
  for (const service of services) {
    const candidate = candidateOf(service);
    const keepGrouped =
      candidate !== undefined && (candidate.explicit || (counts.get(candidate.name) ?? 0) >= 2);
    if (!keepGrouped) {
      items.push({ kind: 'service', services: [service] });
      continue;
    }
    let bucket = buckets.get(candidate.name);
    if (bucket === undefined) {
      bucket = [];
      buckets.set(candidate.name, bucket);
      items.push({ kind: 'group', group: candidate.name, services: bucket });
    }
    bucket.push(service);
  }
  return items;
}

export function groupIcon(services: readonly ServiceView[]): string {
  if (services.some((service) => service.runtime === 'failed')) {
    return 'error';
  }
  if (
    services.some(
      (service) => service.runtime === 'starting' || service.runtime === 'stopping',
    )
  ) {
    return 'sync~spin';
  }
  const running = services.filter((service) => service.runtime === 'running').length;
  if (running === services.length && services.length > 0) {
    return services.every((service) => service.healthy) ? 'pass-filled' : 'warning';
  }
  if (running > 0) {
    return 'warning';
  }
  return 'folder';
}

export function groupDescription(services: readonly ServiceView[]): string {
  const running = services.filter((service) => service.runtime === 'running').length;
  return `${services.length} service(s) · ${running}/${services.length} running`;
}

export function treeChildren(
  view: WorktreeView,
  groupingMode: ServiceGroupingMode = 'auto',
): TreeNode[] {
  const nodes: TreeNode[] = [];
  for (const item of groupServices(view.services, groupingMode)) {
    if (item.kind === 'group' && item.group !== undefined) {
      nodes.push({
        kind: 'serviceGroup',
        worktreePath: view.path,
        group: item.group,
        services: item.services,
      });
    } else if (item.services[0] !== undefined) {
      nodes.push({ kind: 'service', worktreePath: view.path, service: item.services[0] });
    }
  }
  const errorText = view.statusError ?? view.lastError;
  if (view.isPrunable) {
    nodes.push({
      kind: 'info',
      label: 'Action',
      description: 'Folder missing — click to clean',
      tooltip: 'Run Clean Stale Environments to remove this missing worktree from Branchdock state.',
      icon: 'trash',
      commandId: 'branchdock.clean',
    });
  } else if (errorText !== null) {
    nodes.push({
      kind: 'info',
      label: 'Error',
      description: errorText,
      tooltip: `${errorText}\nClick to open the Dashboard for recovery actions.`,
      icon: 'error',
      commandId: 'branchdock.openDashboard',
    });
  } else if (view.preparationStatus === 'discovered' && view.services.length === 0) {
    nodes.push({
      kind: 'info',
      label: 'Start services',
      description: 'Click to set up & start',
      tooltip: 'Sets up dependencies, allocates isolated ports, and starts services for this worktree.',
      icon: 'play',
      commandId: 'branchdock.start',
      commandArgs: [view.path],
    });
  } else if (view.preparationStatus === 'ready' && view.services.length === 0) {
    nodes.push({
      kind: 'info',
      label: 'Configure',
      description: 'No services detected — click to configure',
      tooltip:
        'Opens the shared repository Branchdock configuration (applies to all worktrees, ignored by Git).',
      icon: 'settings-gear',
      commandId: 'branchdock.createConfig',
      commandArgs: [view.path],
    });
  }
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
  if (node['kind'] === 'serviceGroup') {
    const worktreePath = node['worktreePath'];
    return {
      worktreePath: typeof worktreePath === 'string' ? worktreePath : undefined,
      serviceName: undefined,
    };
  }
  return { worktreePath: undefined, serviceName: undefined };
}

/** Extracts selected service names when invoked from a service or group node. */
export function commandServiceNames(arg: unknown): string[] | undefined {
  if (typeof arg !== 'object' || arg === null) {
    return undefined;
  }
  const node = arg as Record<string, unknown>;
  if (node['kind'] === 'service') {
    const service = node['service'];
    if (typeof service === 'object' && service !== null) {
      const name = (service as Record<string, unknown>)['name'];
      return typeof name === 'string' ? [name] : undefined;
    }
  }
  if (node['kind'] === 'serviceGroup') {
    const services = node['services'];
    if (Array.isArray(services)) {
      const names = services
        .map((item) =>
          typeof item === 'object' && item !== null
            ? (item as Record<string, unknown>)['name']
            : undefined,
        )
        .filter((name): name is string => typeof name === 'string');
      return names.length > 0 ? names : undefined;
    }
  }
  return undefined;
}
