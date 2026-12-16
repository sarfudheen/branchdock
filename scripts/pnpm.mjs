import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PNPM_VERSION = '12.29.0';
const isWindows = process.platform === 'win32';

/**
 * Spawns a CLI command cross-platform without `shell: true` (avoiding Node
 * DEP0190 warnings and handling Windows `.cmd` shims via `cmd.exe /d /c`).
 */
export function spawnCli(command, args, options = {}) {
  const spawnOptions = {
    cwd: options.cwd ?? process.cwd(),
    stdio: options.stdio ?? 'inherit',
    windowsHide: true,
    env: options.env ?? process.env,
    encoding: 'utf8',
  };

  let result = spawnSync(command, args, spawnOptions);
  if (isWindows && result.error && (result.error.code === 'ENOENT' || result.error.code === 'EINVAL')) {
    const comspec = process.env.ComSpec || 'cmd.exe';
    result = spawnSync(comspec, ['/d', '/c', command, ...args], spawnOptions);
  }
  return result;
}

function commandWorks(command, args) {
  const result = spawnCli(command, args, { stdio: 'ignore' });
  return !result.error && result.status === 0;
}

/**
 * Resolves an available pnpm invocation across environments where `pnpm`,
 * `corepack`, or only `npx` is installed (for example Node 25+ without Corepack).
 */
export function resolvePnpmRunner() {
  if (commandWorks('pnpm', ['--version'])) {
    return { command: 'pnpm', prefixArgs: [], label: 'pnpm' };
  }
  if (commandWorks('corepack', ['pnpm', '--version'])) {
    return { command: 'corepack', prefixArgs: ['pnpm'], label: 'corepack pnpm' };
  }
  return {
    command: 'npx',
    prefixArgs: ['-y', `pnpm@${PNPM_VERSION}`],
    label: `npx -y pnpm@${PNPM_VERSION}`,
  };
}

export function runPnpm(args, options = {}) {
  const runner = options.runner ?? resolvePnpmRunner();
  const result = spawnCli(runner.command, [...runner.prefixArgs, ...args], options);
  if (result.error) {
    throw result.error;
  }
  return result;
}

const isEntrypoint =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];

if (isEntrypoint) {
  const result = runPnpm(process.argv.slice(2));
  process.exit(result.status ?? 1);
}
