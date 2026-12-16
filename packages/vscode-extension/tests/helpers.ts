import { createTestEngine, type TestRepo } from '../../core/tests/integration/fixtures.js';

type Cleanup = () => void | Promise<void>;

export interface CleanupTracker {
  on(cleanup: Cleanup): void;
  trackRepo(repo: TestRepo): TestRepo;
  trackEngineStop(worktreePath: string): void;
  run(): Promise<void>;
}

/** Collects per-test cleanup so every test file can run them in afterEach. */
export function createCleanupTracker(): CleanupTracker {
  const cleanups: Cleanup[] = [];
  return {
    on(cleanup) {
      cleanups.push(cleanup);
    },
    trackRepo(repo) {
      cleanups.push(() => repo.dispose());
      return repo;
    },
    trackEngineStop(worktreePath) {
      cleanups.push(async () => {
        const engine = createTestEngine();
        await engine.stopServices(worktreePath).catch(() => undefined);
      });
    },
    async run() {
      while (cleanups.length > 0) {
        const cleanup = cleanups.pop();
        if (cleanup !== undefined) {
          try {
            await cleanup();
          } catch {
            // Cleanup is best effort.
          }
        }
      }
    },
  };
}

export function twoServiceConfig(portBase: number): Record<string, unknown> {
  return {
    dependencyStrategy: 'symlink',
    ports: {
      strategy: 'incremental',
      ranges: {
        web: [portBase, portBase + 9],
        api: [portBase + 10, portBase + 19],
      },
    },
    services: [
      {
        name: 'web',
        directory: '.',
        command: 'node server.mjs',
        portVariable: 'PORT',
        dependsOn: ['api'],
        healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 15_000 },
      },
      {
        name: 'api',
        directory: '.',
        command: 'node server.mjs',
        portVariable: 'API_PORT',
        healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 15_000 },
      },
    ],
  };
}

export async function waitFor(
  condition: () => boolean | Promise<boolean>,
  timeoutMs = 15_000,
): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await condition()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for condition.');
}
