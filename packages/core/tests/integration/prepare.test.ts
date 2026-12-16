import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorktreeManagerError } from '../../src/errors.js';
import {
  createMainNodeModules,
  createTestEngine,
  createTestRepo,
  findFreePortBlock,
  markMainVerified,
  stateDbPath,
  writeCommitConfig,
  type TestRepo,
} from './fixtures.js';

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) {
      await cleanup().catch(() => undefined);
    }
  }
});

function trackRepo(repo: TestRepo): TestRepo {
  cleanups.push(() => repo.dispose());
  return repo;
}

function servicesConfig(base: number, dependencyStrategy: 'symlink' | 'auto' = 'symlink') {
  return {
    dependencyStrategy,
    ports: {
      strategy: 'incremental',
      ranges: {
        backend: [base, base + 9],
        frontend: [base + 10, base + 19],
        default: [base + 20, base + 29],
      },
    },
    services: [
      {
        name: 'frontend',
        directory: '.',
        command: 'node server.mjs',
        portVariable: 'VITE_PORT',
        dependsOn: ['backend'],
        healthCheck: { type: 'http', path: '/', intervalMs: 100, timeoutMs: 8000 },
      },
      {
        name: 'backend',
        directory: '.',
        command: 'node server.mjs',
        portVariable: 'API_PORT',
        healthCheck: { type: 'http', path: '/health', intervalMs: 100, timeoutMs: 8000 },
      },
    ],
  };
}

describe('integration: prepareWorktree', () => {
  it('discovers and concurrently prepares three worktrees with unique ports and symlinked dependencies', async () => {
    const base = await findFreePortBlock(30);
    const repo = trackRepo(await createTestRepo());
    await writeCommitConfig(repo, servicesConfig(base));
    await createMainNodeModules(repo);
    const agentA = await repo.createWorktree('agent-a');
    const agentB = await repo.createWorktree('agent-b');
    const agentC = await repo.createWorktree('agent-c', { detached: true });
    const engine = createTestEngine();
    cleanups.push(async () => {
      for (const agent of [agentA, agentB, agentC]) {
        await engine.stopServices(agent).catch(() => undefined);
      }
    });

    const discovered = await engine.discoverWorktrees(repo.mainPath);
    expect(discovered).toHaveLength(4);
    expect(discovered[0]).toMatchObject({ path: repo.mainPath, isMain: true, branch: 'main' });
    const detached = discovered.find((worktree) => worktree.path === agentC);
    expect(detached).toMatchObject({ isMain: false, isDetached: true, branch: null });

    const results = await Promise.all(
      [agentA, agentB, agentC].map((agent) => engine.prepareWorktree(agent)),
    );
    for (const result of results) {
      expect(result.status).toBe('prepared');
      expect(result.configSource).toBe('file');
      expect(result.dependencies.decision.strategy).toBe('symlink');
      expect(result.dependencies.status).toBe('linked');
      expect(result.ports).toHaveLength(2);
      expect(result.services.map((service) => service.name)).toEqual(['frontend', 'backend']);
    }

    const frontendPorts = results.map(
      (result) => result.ports.find((allocation) => allocation.serviceName === 'frontend')?.port,
    );
    const backendPorts = results.map(
      (result) => result.ports.find((allocation) => allocation.serviceName === 'backend')?.port,
    );
    expect(new Set(frontendPorts).size).toBe(3);
    expect(new Set(backendPorts).size).toBe(3);
    expect(new Set([...frontendPorts, ...backendPorts]).size).toBe(6);
    expect([...frontendPorts].sort()).toEqual([base + 10, base + 11, base + 12]);
    expect([...backendPorts].sort()).toEqual([base, base + 1, base + 2]);

    const mainNodeModules = await fs.realpath(path.join(repo.mainPath, 'node_modules'));
    for (const agent of [agentA, agentB, agentC]) {
      const nodeModules = path.join(agent, 'node_modules');
      const stats = await fs.lstat(nodeModules);
      expect(stats.isSymbolicLink()).toBe(true);
      expect(await fs.realpath(nodeModules)).toBe(mainNodeModules);

      const generated = await fs.readFile(path.join(agent, '.env.worktree.local'), 'utf8');
      expect(generated).toContain('WORKTREE_MANAGER_WORKTREE_ID=');
      expect(generated).toContain('WORKTREE_MANAGER_FRONTEND_PORT=');
      expect(generated).toContain('WORKTREE_MANAGER_BACKEND_PORT=');
      expect(generated).toContain('VITE_PORT=');
      expect(generated).toContain('API_PORT=');
      if (process.platform !== 'win32') {
        const mode = (await fs.stat(path.join(agent, '.env.worktree.local'))).mode & 0o777;
        expect(mode).toBe(0o600);
      }
    }

    const excludePath = path.join(repo.mainPath, '.git', 'info', 'exclude');
    const excludeLines = (await fs.readFile(excludePath, 'utf8'))
      .split(/\r?\n/)
      .filter((line) => line.trim() === '/.env.worktree.local');
    expect(excludeLines).toHaveLength(1);

    // A second prepare is a no-op and keeps the generated file unchanged.
    const beforeGenerated = await fs.readFile(path.join(agentA, '.env.worktree.local'), 'utf8');
    const again = await engine.prepareWorktree(agentA);
    expect(again.status).toBe('already-prepared');
    expect(again.dependencies.status).toBe('already-satisfied');
    expect(again.environment.copiedFiles).toEqual([]);
    const afterGenerated = await fs.readFile(path.join(agentA, '.env.worktree.local'), 'utf8');
    expect(afterGenerated).toBe(beforeGenerated);

    const status = await engine.getStatus(agentA);
    expect(status.preparation.status).toBe('ready');
    expect(status.preparation.dependencyStrategy).toBe('symlink');
    expect(status.preparation.dependencyRationale).toContain('symlink');
    expect(status.preparation.dependencyFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(status.services.map((service) => service.runtime)).toEqual(['stopped', 'stopped']);
    const byService = (a: { serviceName: string }, b: { serviceName: string }): number =>
      a.serviceName.localeCompare(b.serviceName);
    expect([...status.ports].sort(byService)).toEqual([...again.ports].sort(byService));
    expect(status.stale).toBe(false);
    expect([...(await engine.getPorts(agentA))].sort(byService)).toEqual([...again.ports].sort(byService));
  });

  it('copies env files safely, preserves existing files, and handles duplicate PORT variables', async () => {
    const base = await findFreePortBlock(10);
    const repo = trackRepo(await createTestRepo());
    await writeCommitConfig(repo, {
      dependencyStrategy: 'symlink',
      environment: {
        copy: ['.env', '.env.local', '.env.development', '.env.missing'],
        exclude: ['.env.production'],
        overwrite: false,
        generatedEnvFile: '.env.worktree.local',
      },
      ports: { strategy: 'incremental', ranges: { default: [base, base + 9] } },
      services: [
        { name: 'web', command: 'node server.mjs', portVariable: 'PORT' },
        { name: 'api', command: 'node server.mjs', portVariable: 'PORT' },
      ],
    });
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-env');
    const engine = createTestEngine();

    // Untracked env files exist in the reference worktree only.
    await repo.writeFile('.env', 'SECRET=reference-secret\n', 0o640);
    await repo.writeFile('.env.local', 'LOCAL=reference-local\n');
    await repo.writeFile('.env.development', 'DEV=1\n');
    await repo.writeFile('.env.production', 'PROD=reference-production\n');
    await fs.writeFile(path.join(agent, '.env.local'), 'LOCAL=target-custom\n', 'utf8');

    const result = await engine.prepareWorktree(agent);
    expect(result.environment.copiedFiles).toEqual(['.env', '.env.development']);
    expect(result.environment.skippedFiles).toEqual(
      expect.arrayContaining([
        { file: '.env.local', reason: 'exists' },
        { file: '.env.missing', reason: 'missing' },
      ]),
    );
    expect(await fs.readFile(path.join(agent, '.env'), 'utf8')).toBe('SECRET=reference-secret\n');
    expect(await fs.readFile(path.join(agent, '.env.local'), 'utf8')).toBe('LOCAL=target-custom\n');
    await expect(fs.access(path.join(agent, '.env.production'))).rejects.toThrow();
    if (process.platform !== 'win32') {
      expect((await fs.stat(path.join(agent, '.env'))).mode & 0o777).toBe(0o640);
    }

    const generated = await fs.readFile(path.join(agent, '.env.worktree.local'), 'utf8');
    expect(generated).not.toMatch(/^PORT=/m);
    expect(generated).toMatch(/^WORKTREE_MANAGER_WEB_PORT="\d+"$/m);
    expect(generated).toMatch(/^WORKTREE_MANAGER_API_PORT="\d+"$/m);
    expect(result.environment.generatedEnvVariables).not.toContain('PORT');
    expect(result.environment.generatedEnvVariables).toContain('WORKTREE_MANAGER_WEB_PORT');
    expect(result.environment.gitExcludeUpdated).toBe(true);
    expect(result.ports.map((allocation) => allocation.port).sort()).toEqual([base, base + 1]);

    // Secrets must not reach SQLite, WAL files, or logs.
    const dbPath = await stateDbPath(repo);
    for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      try {
        const content = await fs.readFile(file);
        const text = content.toString('latin1');
        expect(text).not.toContain('reference-secret');
        expect(text).not.toContain('LOCAL=reference-local');
        expect(text).not.toContain('reference-production');
      } catch {
        // WAL files may not exist.
      }
    }
    const logDir = path.join(repo.mainPath, '.git', 'worktree-manager', 'logs');
    const logEntries = await fs.readdir(logDir, { recursive: true }).catch(() => []);
    expect(logEntries).toEqual([]);

    // overwrite: true replaces existing target files on the next prepare.
    const configPath = path.join(agent, '.worktree-manager.json');
    const config = JSON.parse(await fs.readFile(configPath, 'utf8')) as {
      environment: { overwrite: boolean };
    };
    config.environment.overwrite = true;
    await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8');

    const overwritten = await engine.prepareWorktree(agent);
    expect(overwritten.environment.copiedFiles).toContain('.env.local');
    expect(await fs.readFile(path.join(agent, '.env.local'), 'utf8')).toBe('LOCAL=reference-local\n');
    expect(overwritten.dependencies.status).toBe('already-satisfied');
    expect(overwritten.ports.map((allocation) => allocation.port).sort()).toEqual([base, base + 1]);
    expect(await fs.readFile(path.join(agent, '.env.worktree.local'), 'utf8')).toBe(generated);
  });

  it('rejects a generated env file that Git tracks', async () => {
    const base = await findFreePortBlock(1);
    const repo = trackRepo(await createTestRepo());
    await writeCommitConfig(repo, {
      dependencyStrategy: 'symlink',
      ports: { strategy: 'incremental', ranges: { default: [base, base] } },
      services: [],
    });
    await repo.writeFile('.env.worktree.local', 'TRACKED=1\n');
    await repo.commitAll('track generated env file');
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-tracked');
    const engine = createTestEngine();

    try {
      await engine.prepareWorktree(agent);
      expect.unreachable('prepare should fail');
    } catch (error) {
      expect(error).toBeInstanceOf(WorktreeManagerError);
      expect((error as WorktreeManagerError).code).toBe('ENV_GENERATED_FILE_TRACKED');
    }
    const status = await engine.getStatus(agent);
    expect(status.preparation.status).toBe('error');
    expect(status.preparation.lastError).toContain('tracked by Git');
  });

  it('selects auto dependency strategies, blocks invalid overwrites, and replaces them with force', async () => {
    const repo = trackRepo(await createTestRepo());
    await writeCommitConfig(repo, { dependencyStrategy: 'auto', services: [] });
    await createMainNodeModules(repo);
    const agentAuto = await repo.createWorktree('agent-auto');
    const engine = createTestEngine();

    // Reference is not verified in state.db, so auto chooses cached-install.
    const first = await engine.prepareWorktree(agentAuto);
    expect(first.dependencies.decision.strategy).toBe('cached-install');
    expect(first.dependencies.status).toBe('installed');
    expect(first.dependencies.decision.rationale).toContain('not verified');
    expect(first.dependencies.decision.signals.referenceVerified).toBe(false);
    const autoNodeModules = path.join(agentAuto, 'node_modules');
    expect((await fs.lstat(autoNodeModules)).isSymbolicLink()).toBe(false);
    expect((await fs.stat(autoNodeModules)).isDirectory()).toBe(true);

    const second = await engine.prepareWorktree(agentAuto);
    expect(second.status).toBe('already-prepared');
    expect(second.dependencies.status).toBe('already-satisfied');

    // Changing a manifest invalidates the recorded install.
    const pkgPath = path.join(agentAuto, 'package.json');
    const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8')) as Record<string, unknown>;
    pkg.description = 'changed in worktree';
    await fs.writeFile(pkgPath, JSON.stringify(pkg, null, 2), 'utf8');
    await expect(engine.prepareWorktree(agentAuto)).rejects.toMatchObject({ code: 'DEPENDENCY_CONFLICT' });
    expect((await engine.getStatus(agentAuto)).preparation.status).toBe('error');

    const forced = await engine.prepareWorktree(agentAuto, { force: true });
    expect(forced.status).toBe('prepared');
    expect(forced.dependencies.decision.strategy).toBe('cached-install');
    expect(forced.dependencies.status).toBe('installed');

    // Reference node_modules was never modified.
    await expect(
      fs.access(path.join(repo.mainPath, 'node_modules', 'fixture-dep', 'index.js')),
    ).resolves.toBeUndefined();

    // With a verified reference, auto chooses symlink.
    const agentLinked = await repo.createWorktree('agent-linked');
    await markMainVerified(repo, engine);
    const linked = await engine.prepareWorktree(agentLinked);
    expect(linked.dependencies.decision.strategy).toBe('symlink');
    expect(linked.dependencies.status).toBe('linked');
    expect(linked.dependencies.decision.signals.referenceVerified).toBe(true);
    const linkedNodeModules = path.join(agentLinked, 'node_modules');
    expect((await fs.lstat(linkedNodeModules)).isSymbolicLink()).toBe(true);
    expect(await fs.realpath(linkedNodeModules)).toBe(await fs.realpath(path.join(repo.mainPath, 'node_modules')));

    // Explicit symlink refuses mismatched fingerprints.
    const agentMismatch = await repo.createWorktree('agent-mismatch');
    const lockfilePath = path.join(agentMismatch, 'package-lock.json');
    const lockfile = JSON.parse(await fs.readFile(lockfilePath, 'utf8')) as Record<string, unknown>;
    lockfile.changed = true;
    await fs.writeFile(lockfilePath, JSON.stringify(lockfile, null, 2), 'utf8');
    await expect(
      engine.prepareWorktree(agentMismatch, { dependencyStrategy: 'symlink' }),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_CONFLICT' });
    await expect(fs.access(path.join(agentMismatch, 'node_modules'))).rejects.toThrow();
  });

  it('serializes concurrent prepares of the same worktree and rejects unprepared or aborted calls', async () => {
    const base = await findFreePortBlock(30);
    const repo = trackRepo(await createTestRepo());
    await writeCommitConfig(repo, servicesConfig(base));
    await createMainNodeModules(repo);
    const agent = await repo.createWorktree('agent-concurrent');
    const other = await repo.createWorktree('agent-unprepared');
    const engineA = createTestEngine();
    const engineB = createTestEngine();
    cleanups.push(async () => {
      await engineA.stopServices(agent).catch(() => undefined);
    });

    const [first, second] = await Promise.all([
      engineA.prepareWorktree(agent),
      engineB.prepareWorktree(agent),
    ]);
    expect([first.status, second.status].sort()).toEqual(['already-prepared', 'prepared']);
    expect(first.ports).toEqual(second.ports);
    expect(first.ports).toHaveLength(2);

    const excludeLines = (await fs.readFile(path.join(repo.mainPath, '.git', 'info', 'exclude'), 'utf8'))
      .split(/\r?\n/)
      .filter((line) => line.trim() === '/.env.worktree.local');
    expect(excludeLines).toHaveLength(1);

    await expect(engineA.startServices(other)).rejects.toMatchObject({ code: 'WORKTREE_NOT_PREPARED' });

    const controller = new AbortController();
    controller.abort();
    await expect(engineA.prepareWorktree(other, { signal: controller.signal })).rejects.toMatchObject({
      code: 'OPERATION_ABORTED',
    });
  });
});
