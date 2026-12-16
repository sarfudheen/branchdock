import { WorktreeManagerError } from '../errors.js';

export interface GraphService {
  name: string;
  dependsOn: readonly string[];
}

/** Dependencies come before dependents. Stable for independent services. */
export function topologicalOrder<T extends GraphService>(services: readonly T[]): T[] {
  const byName = new Map(services.map((service) => [service.name, service]));
  const state = new Map<string, 'visiting' | 'done'>();
  const result: T[] = [];

  const visit = (name: string, trail: readonly string[]): void => {
    const current = byName.get(name);
    if (current === undefined) {
      return;
    }
    const seen = state.get(name);
    if (seen === 'done') {
      return;
    }
    if (seen === 'visiting') {
      const cycle = [...trail.slice(trail.indexOf(name)), name].join(' -> ');
      throw new WorktreeManagerError('CONFIG_INVALID', `Service dependency cycle: ${cycle}.`);
    }
    state.set(name, 'visiting');
    for (const dependency of current.dependsOn) {
      if (byName.has(dependency)) {
        visit(dependency, [...trail, name]);
      }
    }
    state.set(name, 'done');
    result.push(current);
  };

  for (const service of services) {
    visit(service.name, []);
  }
  return result;
}

function assertKnown(services: readonly GraphService[], names: readonly string[]): void {
  const known = new Set(services.map((service) => service.name));
  for (const name of names) {
    if (!known.has(name)) {
      throw new WorktreeManagerError('SERVICE_NOT_FOUND', `Unknown service: "${name}".`, {
        details: { service: name },
      });
    }
  }
}

/**
 * Returns the services to start in topological order: requested names plus
 * transitive dependencies. An empty or omitted list selects every service.
 */
export function expandWithDependencies(
  services: readonly GraphService[],
  requested?: readonly string[],
): string[] {
  const ordered = topologicalOrder(services);
  if (requested === undefined || requested.length === 0) {
    return ordered.map((service) => service.name);
  }
  assertKnown(services, requested);
  const byName = new Map(services.map((service) => [service.name, service]));
  const needed = new Set<string>();

  const add = (name: string): void => {
    if (needed.has(name)) {
      return;
    }
    needed.add(name);
    const service = byName.get(name);
    for (const dependency of service?.dependsOn ?? []) {
      add(dependency);
    }
  };
  for (const name of requested) {
    add(name);
  }
  return ordered.filter((service) => needed.has(service.name)).map((service) => service.name);
}

/**
 * Returns services to stop in reverse topological order: requested names plus
 * transitive dependents. An empty or omitted list selects every service.
 */
export function expandWithDependents(
  services: readonly GraphService[],
  requested?: readonly string[],
): string[] {
  const ordered = topologicalOrder(services);
  if (requested === undefined || requested.length === 0) {
    return ordered
      .slice()
      .reverse()
      .map((service) => service.name);
  }
  assertKnown(services, requested);
  const dependents = new Map<string, string[]>();
  for (const service of services) {
    for (const dependency of service.dependsOn) {
      const list = dependents.get(dependency) ?? [];
      list.push(service.name);
      dependents.set(dependency, list);
    }
  }
  const selected = new Set<string>();
  const add = (name: string): void => {
    if (selected.has(name)) {
      return;
    }
    selected.add(name);
    for (const dependent of dependents.get(name) ?? []) {
      add(dependent);
    }
  };
  for (const name of requested) {
    add(name);
  }
  return ordered
    .slice()
    .reverse()
    .filter((service) => selected.has(service.name))
    .map((service) => service.name);
}

/**
 * Returns requested services plus both transitive dependencies and transitive
 * dependents, in topological order. Used by restart.
 */
export function expandWithNeighborhood(
  services: readonly GraphService[],
  requested?: readonly string[],
): string[] {
  const ordered = topologicalOrder(services);
  if (requested === undefined || requested.length === 0) {
    return ordered.map((service) => service.name);
  }
  assertKnown(services, requested);
  const byName = new Map(services.map((service) => [service.name, service]));
  const dependents = new Map<string, string[]>();
  for (const service of services) {
    for (const dependency of service.dependsOn) {
      const list = dependents.get(dependency) ?? [];
      list.push(service.name);
      dependents.set(dependency, list);
    }
  }
  const selected = new Set<string>();
  const addDependents = (name: string): void => {
    if (selected.has(name)) {
      return;
    }
    selected.add(name);
    for (const dependent of dependents.get(name) ?? []) {
      addDependents(dependent);
    }
  };
  const addDependencies = (name: string): void => {
    const service = byName.get(name);
    for (const dependency of service?.dependsOn ?? []) {
      if (!selected.has(dependency)) {
        addDependents(dependency);
      }
      addDependencies(dependency);
    }
  };
  for (const name of requested) {
    addDependents(name);
  }
  for (const name of [...selected]) {
    addDependencies(name);
  }
  return ordered.filter((service) => selected.has(service.name)).map((service) => service.name);
}
