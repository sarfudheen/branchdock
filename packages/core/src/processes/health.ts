import http from 'node:http';
import net from 'node:net';
import type { HealthCheckDefinition } from '../configuration/schema.js';
import type { ServiceHealth } from './types.js';
import { delay, throwIfAborted } from '../util/async.js';
import type { LogFollower } from './logs.js';

const PORT_IN_USE_PATTERN = /EADDRINUSE|address already in use/i;

export function looksLikePortInUse(text: string): boolean {
  return PORT_IN_USE_PATTERN.test(text);
}

export function probeHttpOnce(port: number, urlPath: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(result);
    };
    const request = http.get(
      {
        host: '127.0.0.1',
        port,
        path: urlPath,
        timeout: Math.max(1, timeoutMs),
        headers: { connection: 'close' },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        response.resume();
        request.destroy();
        finish(status >= 200 && status < 400);
      },
    );
    request.on('timeout', () => {
      request.destroy();
      finish(false);
    });
    request.on('error', () => finish(false));
  });
}

export function probeTcpOnce(port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const finish = (result: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(Math.max(1, timeoutMs), () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

export interface WaitForHealthParams {
  healthCheck: HealthCheckDefinition | null;
  port: number | null;
  /** True while the spawned process is still alive (or owned). */
  isAlive: () => boolean;
  logFollower: LogFollower;
  signal?: AbortSignal;
  /** Poll delay for liveness/stdout probes. Default 100 ms. */
  pollIntervalMs?: number;
}

export interface WaitForHealthResult {
  ready: boolean;
  reason: 'ready' | 'exited' | 'timeout' | 'port-in-use' | 'missing-port';
  message?: string;
}

/**
 * Waits for the configured readiness probe while watching process liveness
 * and the log for EADDRINUSE evidence.
 */
export async function waitForHealth(params: WaitForHealthParams): Promise<WaitForHealthResult> {
  const { healthCheck, port, isAlive, logFollower, signal } = params;
  const pollIntervalMs = params.pollIntervalMs ?? 100;
  const timeoutMs = healthCheck?.timeoutMs ?? 30_000;
  const deadline = Date.now() + timeoutMs;

  let sawPortInUse = false;
  let accumulated = '';
  const scanLog = async (): Promise<string> => {
    const text = await logFollower.readNewText();
    if (text.length > 0) {
      accumulated = (accumulated + text).slice(-65_536);
      if (looksLikePortInUse(accumulated)) {
        sawPortInUse = true;
      }
    }
    return text;
  };

  if (healthCheck !== null && healthCheck.type !== 'stdout' && port === null) {
    return { ready: false, reason: 'missing-port', message: 'This health check needs an allocated port.' };
  }

  for (;;) {
    throwIfAborted(signal);
    const newText = await scanLog();
    if (sawPortInUse) {
      return { ready: false, reason: 'port-in-use', message: 'Service output reports EADDRINUSE.' };
    }
    if (!isAlive()) {
      await scanLog();
      if (sawPortInUse) {
        return { ready: false, reason: 'port-in-use', message: 'Service output reports EADDRINUSE.' };
      }
      return { ready: false, reason: 'exited', message: 'Service process exited before it became ready.' };
    }

    const remaining = deadline - Date.now();
    if (healthCheck === null) {
      // Liveness-only: stay alive for one poll interval.
      if (remaining <= 0) {
        return { ready: true, reason: 'ready' };
      }
      await delay(Math.min(250, remaining), signal);
      continue;
    }

    if (healthCheck.type === 'http' && port !== null) {
      const probeTimeout = Math.max(50, Math.min(1000, remaining <= 0 ? 50 : remaining));
      if (await probeHttpOnce(port, healthCheck.path, probeTimeout)) {
        return { ready: true, reason: 'ready' };
      }
    } else if (healthCheck.type === 'tcp' && port !== null) {
      const probeTimeout = Math.max(50, Math.min(1000, remaining <= 0 ? 50 : remaining));
      if (await probeTcpOnce(port, probeTimeout)) {
        return { ready: true, reason: 'ready' };
      }
    } else if (healthCheck.type === 'stdout') {
      if (newText.length > 0) {
        const pattern = new RegExp(healthCheck.pattern);
        if (pattern.test(accumulated)) {
          return { ready: true, reason: 'ready' };
        }
      }
    }

    if (Date.now() >= deadline) {
      return {
        ready: false,
        reason: 'timeout',
        message: `Readiness check did not pass within ${timeoutMs} ms.`,
      };
    }
    await delay(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())), signal);
  }
}

export interface QuickHealthParams {
  healthCheck: HealthCheckDefinition | null;
  port: number | null;
  logFollower: LogFollower;
  timeoutMs?: number;
}

/** One fast probe used by getStatus; never waits for startup. */
export async function quickHealthCheck(params: QuickHealthParams): Promise<ServiceHealth> {
  const { healthCheck, port } = params;
  if (healthCheck === null) {
    return 'not-applicable';
  }
  if (healthCheck.type === 'stdout') {
    try {
      const text = await params.logFollower.readRecentText();
      return new RegExp(healthCheck.pattern).test(text) ? 'healthy' : 'unhealthy';
    } catch {
      return 'unhealthy';
    }
  }
  if (port === null) {
    return 'unhealthy';
  }
  const timeoutMs = Math.max(50, Math.min(params.timeoutMs ?? 1000, healthCheck.timeoutMs));
  if (healthCheck.type === 'http') {
    return (await probeHttpOnce(port, healthCheck.path, timeoutMs)) ? 'healthy' : 'unhealthy';
  }
  return (await probeTcpOnce(port, timeoutMs)) ? 'healthy' : 'unhealthy';
}
