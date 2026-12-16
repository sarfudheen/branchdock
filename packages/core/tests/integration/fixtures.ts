import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  computeDependencyFingerprint,
  detectPackageManager,
} from '../../src/dependencies/fingerprint.js';
import {
  createSilentLogger,
  createWorktreeEnvironmentEngine,
  type EngineOptions,
  type WorktreeEnvironmentEngine,
} from '../../src/index.js';
import { isPortBindable } from '../../src/ports/allocator.js';
import { MIGRATION_BOOTSTRAP_SQL, STATE_MIGRATIONS, STATE_PRAGMAS } from '../../src/state/schema.js';
import { migrate, openNodeSqliteDriver } from '../../src/state/sqlite.js';
import { StateStore } from '../../src/state/store.js';

const execFileAsync = promisify(execFile);

export const SERVER_SCRIPT = `import http from 'node:http';

const port = Number(
  process.env.API_PORT ??
  process.env.VITE_PORT ??
  process.env.WORKER_PORT ??
  process.env.PORT ??
  process.env.DEBUG_PORT ??
  0,
);
const host = '127.0.0.1';
const name = process.env.WORKTREE_MANAGER_SERVICE_NAME ?? 'service';

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, port, name }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end(\`ok \${name} \${port}\`);
});

server.on('error', (error) => {
  console.error(error && error.message ? error.message : String(error));
  process.exit(1);
});

server.listen(port, host, () => {
  console.log(\`READY \${name} \${port}\`);
});
`;

export const BASE_PACKAGE_JSON = {
  name: 'fixture-app',
  version: '1.0.0',
  private: true,
  packageManager: 'npm@11.0.0',
};

export const BASE_LOCKFILE = {
  name: 'fixture-app',
  version: '1.0.0',
  lockfileVersion: 3,
  requires: true,
  packages: {
    '': {
      name: 'fixture-app',
      version: '1.0.0',
    },
  },
};

export interface TestRepo {
  baseDir: string;
  mainPath: string;
  git(args: string[], cwd?: string): Promise<string>;
  writeFile(relativeToMain: string, content: string, mode?: number): Promise<void>;
  commitAll(message?: string): Promise<void>;
  createWorktree(name: string, options?: { detached?: boolean; branch?: string }): Promise<string>;
  dispose(): Promise<void>;
}

export async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout;
}

export async function createTestRepo(): Promise<TestRepo> {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wtm-int-'));
  const mainPath = path.join(baseDir, 'main');
  await fs.mkdir(mainPath, { recursive: true });

  const git = (args: string[], cwd = mainPath): Promise<string> => runGit(cwd, args);
  await git(['init', '-b', 'main']);
  await git(['config', 'user.email', 'test@example.com']);
  await git(['config', 'user.name', 'Worktree Test']);
  await git(['config', 'commit.gpgsign', 'false']);

  const writeFile = async (relativeToMain: string, content: string, mode?: number): Promise<void> => {
    const target = path.join(mainPath, ...relativeToMain.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, mode === undefined ? 'utf8' : { encoding: 'utf8', mode });
  };

  const commitAll = async (message = 'test fixture commit'): Promise<void> => {
    await git(['add', '-A']);
    await git(['commit', '-m', message, '--allow-empty']);
  };

  const repo: TestRepo = {
    baseDir,
    mainPath,
    git,
    writeFile,
    commitAll,
    async createWorktree(name, options = {}) {
      const target = path.join(baseDir, name);
      const args = options.detached
        ? ['worktree', 'add', '--detach', target]
        : ['worktree', 'add', '-b', options.branch ?? `feature/${name}`, target];
      await git(args);
      return fs.realpath(target);
    },
    async dispose() {
      await fs.rm(baseDir, { recursive: true, force: true });
    },
  };

  await writeFile('package.json', `${JSON.stringify(BASE_PACKAGE_JSON, null, 2)}\n`);
  await writeFile('package-lock.json', `${JSON.stringify(BASE_LOCKFILE, null, 2)}\n`);
  await writeFile('server.mjs', SERVER_SCRIPT);
  await commitAll('initial commit');
  return repo;
}

export async function writeCommitConfig(repo: TestRepo, config: unknown): Promise<void> {
  await repo.writeFile('.worktree-manager.json', `${JSON.stringify(config, null, 2)}\n`);
  await repo.commitAll('add worktree-manager config');
}

export async function createMainNodeModules(repo: TestRepo): Promise<void> {
  const nodeModules = path.join(repo.mainPath, 'node_modules');
  await fs.mkdir(path.join(nodeModules, 'fixture-dep'), { recursive: true });
  await fs.writeFile(path.join(nodeModules, 'fixture-dep', 'index.js'), 'export const ok = true;\n', 'utf8');
}

export async function findFreePortBlock(size: number): Promise<number> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const start = 20_000 + Math.floor(Math.random() * 30_000);
    let free = true;
    for (let port = start; port < start + size; port += 1) {
      if (!(await isPortBindable(port))) {
        free = false;
        break;
      }
    }
    if (free) {
      return start;
    }
  }
  throw new Error(`Could not find a free port block of size ${size}.`);
}

export function createTestEngine(options: EngineOptions = {}): WorktreeEnvironmentEngine {
  return createWorktreeEnvironmentEngine({
    logger: createSilentLogger(),
    stopGraceMs: 800,
    ...options,
  });
}

export async function httpGet(port: number, urlPath = '/'): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = http.get(
      { host: '127.0.0.1', port, path: urlPath, timeout: 2000, headers: { connection: 'close' } },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
        });
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
      },
    );
    request.on('timeout', () => {
      request.destroy(new Error('HTTP request timed out'));
    });
    request.on('error', reject);
  });
}

export async function waitFor(
  condition: () => Promise<boolean> | boolean,
  timeoutMs = 5000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await condition()) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Condition not met within ${timeoutMs} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

export async function commonDirOf(repo: TestRepo): Promise<string> {
  const output = await repo.git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return fs.realpath(output.trim());
}

/**
 * Marks the main worktree as a verified, previously installed reference in
 * state.db so the auto strategy can select symlink.
 */
export async function markMainVerified(repo: TestRepo, engine: WorktreeEnvironmentEngine): Promise<void> {
  await engine.discoverWorktrees(repo.mainPath);
  const commonDir = await commonDirOf(repo);
  const detection = await detectPackageManager(repo.mainPath, 'auto');
  const fingerprint = await computeDependencyFingerprint(repo.mainPath, detection);
  const driver = await openNodeSqliteDriver(path.join(commonDir, 'worktree-manager', 'state.db'), {
    pragmas: STATE_PRAGMAS,
  });
  try {
    migrate(driver, STATE_MIGRATIONS, MIGRATION_BOOTSTRAP_SQL, () => new Date());
    const store = new StateStore(driver, () => new Date());
    const mainRow = store.listWorktrees().find((row) => row.is_main === 1);
    if (mainRow === undefined) {
      throw new Error('Main worktree row not found in state.db');
    }
    store.setReady(mainRow.id, {
      packageManager: fingerprint.packageManager,
      dependencyStrategy: 'install',
      dependencyRationale: 'test fixture: verified reference',
      dependencyFingerprint: fingerprint.combined,
      nodeModulesKind: 'installed',
      generatedEnvFile: '.env.worktree.local',
      preparedAt: new Date().toISOString(),
    });
  } finally {
    driver.close();
  }
}

export async function stateDbPath(repo: TestRepo): Promise<string> {
  return path.join(await commonDirOf(repo), 'worktree-manager', 'state.db');
}
