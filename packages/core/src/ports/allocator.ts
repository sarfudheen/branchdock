import net from 'node:net';
import { WorktreeManagerError } from '../errors.js';
import type { StateStore } from '../state/store.js';
import { throwIfAborted } from '../util/async.js';
import type { PortAllocation } from './types.js';

/** Checks whether a TCP port can be bound exclusively on the loopback host. */
export function isPortBindable(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    let settled = false;
    const finish = (result: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(result);
    };
    server.once('error', () => finish(false));
    server.once('listening', () => {
      server.close(() => finish(true));
    });
    try {
      server.unref();
      server.listen({ port, host, exclusive: true });
    } catch {
      finish(false);
    }
  });
}

export interface FindAvailablePortOptions {
  range: readonly [number, number];
  reserved: ReadonlySet<number>;
  isBindable: (port: number) => Promise<boolean>;
  exclude?: ReadonlySet<number>;
  signal?: AbortSignal;
  rangeKey?: string;
}

/**
 * Finds the lowest port in the inclusive range that is not reserved, not
 * excluded, and bindable. Throws PORT_RANGE_EXHAUSTED when none is free.
 */
export async function findAvailablePort(options: FindAvailablePortOptions): Promise<number> {
  const [start, end] = options.range;
  for (let port = start; port <= end; port += 1) {
    throwIfAborted(options.signal);
    if (options.reserved.has(port) || options.exclude?.has(port)) {
      continue;
    }
    if (await options.isBindable(port)) {
      return port;
    }
  }
  throw new WorktreeManagerError(
    'PORT_RANGE_EXHAUSTED',
    `No free port is available in range [${start}, ${end}]${options.rangeKey === undefined ? '' : ` ("${options.rangeKey}")`}.`,
    {
      details: {
        rangeKey: options.rangeKey ?? null,
        rangeStart: start,
        rangeEnd: end,
      },
    },
  );
}

export interface ServicePortRequest {
  serviceName: string;
  rangeKey: string;
}

export interface SynchronizePortsParams {
  store: StateStore;
  worktreeId: string;
  ranges: Readonly<Record<string, readonly [number, number]>>;
  /** Services in display order. */
  services: readonly ServicePortRequest[];
  /** Ports to avoid per service name, used during conflict recovery. */
  excludePorts?: ReadonlyMap<string, number>;
  isBindable?: (port: number) => Promise<boolean>;
  now: () => Date;
  signal?: AbortSignal;
  onAllocated?: (allocation: PortAllocation) => void;
  onReleased?: (allocation: PortAllocation) => void;
}

/**
 * Keeps existing reservations for unchanged services, releases reservations
 * for removed or re-ranged services, and allocates ports for new services.
 *
 * The caller must hold the state lock. Each insert is a single statement and
 * the UNIQUE(port) constraint is the final guard.
 */
export async function synchronizePorts(params: SynchronizePortsParams): Promise<PortAllocation[]> {
  const { store, worktreeId, ranges, services, signal } = params;
  const isBindable = params.isBindable ?? isPortBindable;

  const allAllocations = store.listPortAllocations();
  const reserved = new Set<number>(allAllocations.map((allocation) => allocation.port));
  const existingByService = new Map<string, PortAllocation>();
  for (const allocation of allAllocations) {
    if (allocation.worktreeId === worktreeId) {
      existingByService.set(allocation.serviceName, allocation);
    }
  }

  const requestedNames = new Set(services.map((service) => service.serviceName));

  // Release reservations for services that no longer exist.
  for (const [serviceName, allocation] of [...existingByService]) {
    if (!requestedNames.has(serviceName)) {
      store.deletePortAllocation(worktreeId, serviceName);
      reserved.delete(allocation.port);
      existingByService.delete(serviceName);
      params.onReleased?.(allocation);
    }
  }

  const result: PortAllocation[] = [];

  for (const service of services) {
    throwIfAborted(signal);
    const existing = existingByService.get(service.serviceName);
    if (existing !== undefined && existing.rangeKey === service.rangeKey) {
      result.push(existing);
      continue;
    }
    if (existing !== undefined) {
      store.deletePortAllocation(worktreeId, service.serviceName);
      reserved.delete(existing.port);
      existingByService.delete(service.serviceName);
      params.onReleased?.(existing);
    }

    const range = ranges[service.rangeKey];
    if (range === undefined) {
      throw new WorktreeManagerError(
        'CONFIG_INVALID',
        `Unknown port range "${service.rangeKey}" for service "${service.serviceName}".`,
      );
    }

    const excluded = params.excludePorts?.get(service.serviceName);
    const port = await findAvailablePort({
      range,
      reserved,
      isBindable,
      rangeKey: service.rangeKey,
      ...(excluded === undefined ? {} : { exclude: new Set([excluded]) }),
      ...(signal === undefined ? {} : { signal }),
    });

    const allocation: PortAllocation = {
      worktreeId,
      serviceName: service.serviceName,
      port,
      rangeKey: service.rangeKey,
      allocatedAt: params.now().toISOString(),
    };
    store.insertPortAllocation(allocation);
    reserved.add(port);
    existingByService.set(service.serviceName, allocation);
    result.push(allocation);
    params.onAllocated?.(allocation);
  }

  return result;
}
