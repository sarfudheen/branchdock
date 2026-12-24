import { closeSync, existsSync, openSync } from 'node:fs';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { spawn } from 'cross-spawn';
import { WorktreeManagerError } from '../errors.js';
import { errorMessage } from '../util/async.js';
import { isPidAlive } from './ownership.js';
import { prepareLogFile } from './logs.js';

export interface SpawnDetachedParams {
  /** Resolved argv: [executable, ...args]. */
  argv: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  logFile: string;
}

export interface SpawnDetachedResult {
  pid: number;
  pgid: number | null;
  child: ChildProcess;
  isAlive(): boolean;
  exitInfo(): { code: number | null; signal: string | null } | null;
}

const WINDOWS_SHIM_COMMANDS = new Set(['npm', 'pnpm', 'yarn', 'npx']);

function needsHiddenConsoleTrampoline(command: string): boolean {
  if (process.platform !== 'win32') {
    return false;
  }
  const base = path.basename(command).toLowerCase();
  const stem = base.replace(/\.(cmd|bat|exe)$/i, '');
  return WINDOWS_SHIM_COMMANDS.has(stem) || /\.(cmd|bat)$/i.test(base);
}

function quoteCmdToken(token: string): string {
  if (token.length === 0 || /[\s"&|<>^()!%]/.test(token)) {
    return `"${token.replace(/"/g, '\\"')}"`;
  }
  return token;
}

const WIN_TRAMPOLINE_SCRIPT = [
  "const { spawn } = require('node:child_process');",
  'const spec = JSON.parse(process.env.BRANCHDOCK_WIN_EXEC);',
  'delete process.env.BRANCHDOCK_WIN_EXEC;',
  'if (spec.clearElectronAsNode) { delete process.env.ELECTRON_RUN_AS_NODE; }',
  "const child = spawn(spec.command, spec.args, { stdio: 'inherit', windowsHide: true, detached: false, ...(spec.verbatim ? { windowsVerbatimArguments: true } : {}) });",
  "child.on('error', (err) => { console.error(err && err.message ? err.message : String(err)); process.exit(1); });",
  "child.on('exit', (code, signal) => { process.exit(code ?? (signal ? 1 : 0)); });",
].join(' ');

interface ResolvedSpawn {
  command: string;
  args: string[];
  extraEnv?: Record<string, string>;
}

/**
 * On Windows, `detached: true` uses DETACHED_PROCESS (no console), which
 * causes `.cmd` shims and `npm` child scripts (`cmd.exe`) to open a visible
 * Command Prompt window. Wrapping those commands in a detached headless `node`
 * trampoline that spawns the target with `detached: false, windowsHide: true`
 * (`CREATE_NO_WINDOW`) keeps services alive after CLI exit with zero popups.
 */
function resolveSpawnTarget(argv: readonly string[]): ResolvedSpawn {
  const [rawCommand, ...rest] = argv;
  if (rawCommand === undefined || rawCommand.length === 0) {
    return { command: '', args: [] };
  }
  if (!needsHiddenConsoleTrampoline(rawCommand)) {
    return { command: rawCommand, args: rest };
  }

  let innerCommand = rawCommand;
  let innerArgs = rest;
  let verbatim = false;

  if (path.basename(rawCommand).toLowerCase().replace(/\.(cmd|exe)$/i, '') === 'npm') {
    const npmCli = path.join(
      path.dirname(process.execPath),
      'node_modules',
      'npm',
      'bin',
      'npm-cli.js',
    );
    if (existsSync(npmCli)) {
      innerCommand = process.execPath;
      innerArgs = [npmCli, ...rest];
    }
  }

  if (innerCommand === rawCommand) {
    const cmdLine = [rawCommand, ...rest].map(quoteCmdToken).join(' ');
    innerCommand = process.env.ComSpec ?? 'cmd.exe';
    innerArgs = ['/d', '/s', '/c', `"${cmdLine}"`];
    verbatim = true;
  }

  const isElectronHost = path.basename(process.execPath).toLowerCase() !== 'node.exe';
  const extraEnv: Record<string, string> = {
    BRANCHDOCK_WIN_EXEC: JSON.stringify({
      command: innerCommand,
      args: innerArgs,
      verbatim,
      clearElectronAsNode: isElectronHost && process.env.ELECTRON_RUN_AS_NODE === undefined,
    }),
  };
  if (isElectronHost) {
    extraEnv.ELECTRON_RUN_AS_NODE = '1';
  }

  return {
    command: process.execPath,
    args: ['-e', WIN_TRAMPOLINE_SCRIPT],
    extraEnv,
  };
}

/**
 * Spawns a detached background service with stdout and stderr redirected to
 * the service log file. The child keeps running after the caller exits.
 * No shell is used; cross-spawn handles Windows .cmd shims.
 */
export async function spawnDetachedService(
  params: SpawnDetachedParams,
): Promise<SpawnDetachedResult> {
  const { command, args, extraEnv } = resolveSpawnTarget(params.argv);
  if (command.length === 0) {
    throw new WorktreeManagerError('SERVICE_START_FAILED', 'Service command is empty.');
  }

  await prepareLogFile(params.logFile);

  const stdoutFd = openSync(params.logFile, 'a', 0o600);
  const stderrFd = openSync(params.logFile, 'a', 0o600);

  let child: ChildProcess;
  try {
    child = spawn(command, args, {
      cwd: params.cwd,
      env: extraEnv === undefined ? params.env : { ...params.env, ...extraEnv },
      detached: true,
      windowsHide: true,
      stdio: ['ignore', stdoutFd, stderrFd],
    });
  } catch (error) {
    closeSync(stdoutFd);
    closeSync(stderrFd);
    throw new WorktreeManagerError(
      'SERVICE_START_FAILED',
      `Could not start service command "${command}": ${errorMessage(error)}`,
      { cause: error },
    );
  }

  const spawnResult = await new Promise<{ pid: number }>((resolve, reject) => {
    const onSpawn = (): void => {
      child.removeListener('error', onError);
      if (child.pid === undefined) {
        reject(new WorktreeManagerError('SERVICE_START_FAILED', `Service command "${command}" has no PID.`));
        return;
      }
      resolve({ pid: child.pid });
    };
    const onError = (error: Error): void => {
      child.removeListener('spawn', onSpawn);
      reject(
        new WorktreeManagerError(
          'SERVICE_START_FAILED',
          `Could not start service command "${command}": ${errorMessage(error)}`,
          { cause: error },
        ),
      );
    };
    child.once('spawn', onSpawn);
    child.once('error', onError);
  }).catch((error) => {
    closeSync(stdoutFd);
    closeSync(stderrFd);
    throw error;
  });

  // The child inherited duplicates of the descriptors; close the parent copies.
  try {
    closeSync(stdoutFd);
  } catch {
    // Ignore close errors.
  }
  try {
    closeSync(stderrFd);
  } catch {
    // Ignore close errors.
  }

  let exit: { code: number | null; signal: string | null } | null = null;
  child.once('exit', (code, signal) => {
    exit = { code, signal };
  });
  child.on('error', () => {
    // Errors after spawn (for example failed kill) must not crash the process.
  });
  child.unref();

  const pid = spawnResult.pid;
  return {
    pid,
    pgid: process.platform === 'win32' ? null : pid,
    child,
    isAlive(): boolean {
      return exit === null && isPidAlive(pid);
    },
    exitInfo(): { code: number | null; signal: string | null } | null {
      return exit;
    },
  };
}
