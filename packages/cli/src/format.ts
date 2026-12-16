import type {
  CleanupResult,
  PortAllocation,
  PrepareAndStartResult,
  PreparationResult,
  ServiceResult,
  Worktree,
  WorktreeEnvironmentStatus,
} from '@worktree-manager/core';

function branchLabel(worktree: Pick<Worktree, 'branch' | 'isDetached' | 'isBare'>): string {
  if (worktree.branch !== null) {
    return worktree.branch;
  }
  if (worktree.isBare) {
    return '(bare)';
  }
  if (worktree.isDetached) {
    return '(detached)';
  }
  return '(unknown)';
}

export function formatDiscovery(worktrees: readonly Worktree[]): string {
  if (worktrees.length === 0) {
    return 'No worktrees found.';
  }
  return worktrees
    .map((worktree) => {
      const marker = worktree.isMain ? '*' : ' ';
      const flags = [
        worktree.isPrunable ? '[prunable]' : '',
        worktree.isBare ? '[bare]' : '',
      ]
        .filter((flag) => flag.length > 0)
        .join(' ');
      const suffix = flags.length > 0 ? `  ${flags}` : '';
      return `${marker} ${branchLabel(worktree)}  ${worktree.path}  ${worktree.id}${suffix}`;
    })
    .join('\n');
}

export function formatPreparation(result: PreparationResult): string {
  const services =
    result.services.length === 0
      ? 'none'
      : result.services.map((service) => `${service.name}=${service.port ?? '-'}`).join(', ');
  return [
    `${result.worktree.path}: ${result.status}`,
    `  branch: ${branchLabel(result.worktree)}`,
    `  dependencies: ${result.dependencies.decision.strategy} (${result.dependencies.status})`,
    `  services: ${services}`,
    `  env file: ${result.environment.generatedEnvFile}`,
  ].join('\n');
}

export function formatServiceResults(results: readonly ServiceResult[]): string {
  if (results.length === 0) {
    return 'No services selected.';
  }
  return results
    .map((result) => {
      const parts = [`  ${result.name}: ${result.status}`];
      if (result.urls.length > 0) {
        parts.push(result.urls.join(' '));
      }
      if (result.pid !== null) {
        parts.push(`pid ${result.pid}`);
      }
      if (result.error !== null) {
        parts.push(`[${result.error.code}] ${result.error.message}`);
      }
      return parts.join('  ');
    })
    .join('\n');
}

export function formatPrepareAndStart(result: PrepareAndStartResult): string {
  return `${formatPreparation(result.preparation)}\n${formatServiceResults(result.services)}`;
}

export function formatStatus(status: WorktreeEnvironmentStatus): string {
  const stale = status.stale ? '  [stale]' : '';
  const head = `${status.worktree.path} (${branchLabel(status.worktree)})  preparation: ${status.preparation.status}${stale}`;
  if (status.services.length === 0) {
    return `${head}\n  services: none`;
  }
  const lines = status.services.map((service) => {
    const parts = [`  ${service.name}: ${service.runtime}/${service.health}`];
    if (service.urls.length > 0) {
      parts.push(service.urls.join(' '));
    }
    if (service.pid !== null) {
      parts.push(`pid ${service.pid}`);
    }
    if (service.exitCode !== null) {
      parts.push(`exit ${service.exitCode}`);
    }
    return parts.join('  ');
  });
  return [head, ...lines].join('\n');
}

export function formatPorts(ports: readonly PortAllocation[]): string {
  if (ports.length === 0) {
    return 'No ports allocated.';
  }
  return ports.map((port) => `${port.serviceName}: ${port.port} (${port.rangeKey})`).join('\n');
}

export function formatCleanup(result: CleanupResult): string {
  return `Removed ${result.removed.length} stale worktree(s), stopped ${result.stoppedProcesses.length} process(es), released ${result.releasedPorts.length} port(s).`;
}
