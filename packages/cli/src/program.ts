import {
  Command,
  CommanderError,
  InvalidArgumentError,
  Option,
} from 'commander';
import type {
  CleanupResult,
  PrepareAndStartResult,
  PreparationResult,
  ServiceResult,
  WorktreeEnvironmentEngine,
  WorktreeEnvironmentStatus,
} from '@worktree-manager/core';
import { EXIT_CODES, exitCodeForErrorCode } from './exit-codes.js';
import {
  formatCleanup,
  formatDiscovery,
  formatPorts,
  formatPrepareAndStart,
  formatPreparation,
  formatServiceResults,
  formatStatus,
} from './format.js';
import {
  CLI_USAGE_ERROR_CODE,
  toCliError,
  writeJsonEnvelope,
  writeResultEnvelope,
  type BulkEntry,
} from './output.js';

export interface ProgramRuntime {
  engine: WorktreeEnvironmentEngine;
  signal: AbortSignal;
}

interface ActionState {
  exitCode: number;
}

interface CommandOutput<T> {
  data: T;
  human?: string;
  stderr?: string[];
  ok?: boolean;
  exitCode?: number;
}

interface TargetOptions {
  path?: string;
  all?: boolean;
}

interface ServiceCommandOptions extends TargetOptions {
  service?: string[];
}

function jsonOf(command: Command): boolean {
  return command.optsWithGlobals().json === true;
}

function normalizeSelection(services: string[] | undefined): string[] | undefined {
  return services !== undefined && services.length > 0 ? services : undefined;
}

function collectService(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parsePositiveInteger(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new InvalidArgumentError('Must be a positive integer.');
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError('Must be a positive integer.');
  }
  return parsed;
}

function serviceOption(): Option {
  return new Option('--service <name>', 'Service name (repeatable)').argParser(collectService).default([]);
}

function pathOption(): Option {
  return new Option('--path <path>', 'Worktree path (default: current directory)');
}

function targetOptions(command: Command): Command {
  return command
    .addOption(pathOption())
    .addOption(new Option('--all', 'Apply to every registered worktree in this repository').conflicts('path'));
}

function serviceFailureText(service: ServiceResult): string {
  const detail =
    service.error === null ? '' : ` [${service.error.code}]: ${service.error.message}`;
  return `service "${service.name}" ${service.status}${detail}`;
}

function writeHumanBlock(text: string): void {
  if (text.length === 0) {
    return;
  }
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

function emitCommandFailure(state: ActionState, command: string, json: boolean, error: unknown): void {
  const { document, exitCode } = toCliError(error);
  if (json) {
    writeJsonEnvelope({ ok: false, command, error: document });
  } else {
    process.stderr.write(`gk: [${document.code}] ${document.message}\n`);
  }
  state.exitCode = exitCode;
}

async function withCommand<T>(
  state: ActionState,
  command: string,
  json: boolean,
  run: () => Promise<CommandOutput<T>>,
): Promise<void> {
  try {
    const output = await run();
    const ok = output.ok ?? true;
    if (json) {
      writeResultEnvelope(command, ok, output.data);
    } else {
      if (output.human !== undefined) {
        writeHumanBlock(output.human);
      }
      for (const line of output.stderr ?? []) {
        process.stderr.write(`gk: ${line}\n`);
      }
    }
    state.exitCode = output.exitCode ?? (ok ? EXIT_CODES.success : EXIT_CODES.unexpected);
  } catch (error) {
    emitCommandFailure(state, command, json, error);
  }
}

async function withBulkCommand<T>(
  state: ActionState,
  command: string,
  json: boolean,
  runtime: ProgramRuntime,
  runOne: (worktreePath: string) => Promise<CommandOutput<T>>,
): Promise<void> {
  try {
    const worktrees = await runtime.engine.discoverWorktrees(undefined, { signal: runtime.signal });
    const targets = worktrees.filter((worktree) => !worktree.isPrunable && !worktree.isBare);
    const entries: BulkEntry<T>[] = [];
    const humanLines: string[] = [];
    const stderrLines: string[] = [];
    let failedExitCode: number | null = null;

    for (const worktree of targets) {
      try {
        const output = await runOne(worktree.path);
        const ok = output.ok ?? true;
        if (ok) {
          entries.push({ path: worktree.path, ok: true, data: output.data });
        } else {
          entries.push({ path: worktree.path, ok: false, data: output.data });
          failedExitCode ??= output.exitCode ?? EXIT_CODES.unexpected;
        }
        if (!json) {
          humanLines.push(`== ${worktree.path} ==`);
          if (output.human !== undefined && output.human.length > 0) {
            humanLines.push(output.human);
          }
          for (const line of output.stderr ?? []) {
            stderrLines.push(`${worktree.path}: ${line}`);
          }
        }
      } catch (error) {
        const { document, exitCode } = toCliError(error);
        entries.push({ path: worktree.path, ok: false, error: document });
        failedExitCode ??= exitCode;
        if (!json) {
          stderrLines.push(`${worktree.path}: [${document.code}] ${document.message}`);
        }
      }
    }

    const ok = entries.every((entry) => entry.ok);
    if (json) {
      writeResultEnvelope(command, ok, entries);
    } else {
      if (humanLines.length > 0) {
        writeHumanBlock(humanLines.join('\n'));
      } else {
        writeHumanBlock('No worktrees to process.');
      }
      for (const line of stderrLines) {
        process.stderr.write(`gk: ${line}\n`);
      }
    }
    state.exitCode = ok ? EXIT_CODES.success : (failedExitCode ?? EXIT_CODES.unexpected);
  } catch (error) {
    emitCommandFailure(state, command, json, error);
  }
}

function serviceOutput(results: ServiceResult[]): CommandOutput<ServiceResult[]> {
  const failed = results.filter((result) => !result.ready);
  if (failed.length === 0) {
    return {
      data: results,
      human: formatServiceResults(results),
      ok: true,
      exitCode: EXIT_CODES.success,
    };
  }
  const code = failed[0]?.error?.code;
  const stderr = failed.map(serviceFailureText);
  return {
    data: results,
    human: formatServiceResults(results),
    ok: false,
    exitCode: code === undefined ? EXIT_CODES.service : exitCodeForErrorCode(code),
    stderr,
  };
}

function guessCommandName(argv: readonly string[]): string {
  const token = argv.find((item) => !item.startsWith('-'));
  return token ?? 'gk';
}

function normalizeUsageMessage(message: string): string {
  const firstLine = message.trim().split('\n')[0] ?? message.trim();
  return firstLine.replace(/^error:\s*/i, '');
}

function writeUsageError(
  json: boolean,
  command: string,
  message: string,
  humanHint?: string,
): number {
  if (json) {
    writeJsonEnvelope({
      ok: false,
      command,
      error: { code: CLI_USAGE_ERROR_CODE, message },
    });
  } else {
    const hint = humanHint === undefined ? '' : ` ${humanHint}`;
    process.stderr.write(`gk: ${message}${hint}\n`);
  }
  return EXIT_CODES.usage;
}

function buildProgram(runtime: ProgramRuntime, state: ActionState): Command {
  const program = new Command();
  program
    .name('gk')
    .description('Manage isolated development environments for Git worktrees.')
    .version('0.1.0')
    .option('--json', 'Print machine-readable JSON on stdout')
    .exitOverride();

  program
    .command('discover')
    .description('List registered Git worktrees and reconcile shared state')
    .action(async (_options: unknown, command: Command) => {
      const json = jsonOf(command);
      await withCommand(state, 'discover', json, async () => {
        const worktrees = await runtime.engine.discoverWorktrees(undefined, {
          signal: runtime.signal,
        });
        return { data: worktrees, human: formatDiscovery(worktrees) };
      });
    });

  targetOptions(
    program
      .command('prepare')
      .description('Prepare dependencies, env files, ports, and services for a worktree'),
  )
    .option('--force', 'Replace existing dependencies and re-run dependency preparation')
    .action(async (options: TargetOptions & { force?: boolean }, command: Command) => {
      const json = jsonOf(command);
      const runOne = async (targetPath: string): Promise<CommandOutput<PreparationResult>> => {
        const result = await runtime.engine.prepareWorktree(targetPath, {
          ...(options.force === true ? { force: true } : {}),
          signal: runtime.signal,
        });
        return {
          data: result,
          human: formatPreparation(result),
          stderr: result.warnings.map((warning) => `warning: ${warning}`),
        };
      };
      if (options.all === true) {
        await withBulkCommand(state, 'prepare', json, runtime, runOne);
      } else {
        await withCommand(state, 'prepare', json, () =>
          runOne(options.path ?? process.cwd()),
        );
      }
    });

  targetOptions(program.command('start').description('Start services for a prepared worktree'))
    .addOption(serviceOption())
    .action(async (options: ServiceCommandOptions, command: Command) => {
      const json = jsonOf(command);
      const serviceNames = normalizeSelection(options.service);
      const runOne = async (targetPath: string): Promise<CommandOutput<ServiceResult[]>> => {
        const results = await runtime.engine.startServices(targetPath, serviceNames, {
          signal: runtime.signal,
        });
        return serviceOutput(results);
      };
      if (options.all === true) {
        await withBulkCommand(state, 'start', json, runtime, runOne);
      } else {
        await withCommand(state, 'start', json, () =>
          runOne(options.path ?? process.cwd()),
        );
      }
    });

  program
    .command('prepare-start')
    .description('Prepare a worktree and start its services')
    .addOption(pathOption())
    .option('--force', 'Replace existing dependencies and re-run dependency preparation')
    .addOption(serviceOption())
    .action(
      async (
        options: { path?: string; force?: boolean; service?: string[] },
        command: Command,
      ) => {
        const json = jsonOf(command);
        const serviceNames = normalizeSelection(options.service);
        await withCommand(state, 'prepare-start', json, async () => {
          const result = await runtime.engine.prepareAndStart(options.path ?? process.cwd(), {
            ...(options.force === true ? { force: true } : {}),
            ...(serviceNames === undefined ? {} : { serviceNames }),
            signal: runtime.signal,
          });
          const ok = result.ready;
          const code = result.services.find((service) => !service.ready)?.error?.code;
          const exitCode = ok
            ? EXIT_CODES.success
            : code === undefined
              ? EXIT_CODES.service
              : exitCodeForErrorCode(code);
          const stderr = [
            ...result.preparation.warnings.map((warning) => `warning: ${warning}`),
            ...result.services.filter((service) => !service.ready).map(serviceFailureText),
          ];
          return {
            data: result,
            human: formatPrepareAndStart(result),
            ok,
            exitCode,
            stderr,
          };
        });
      },
    );

  targetOptions(program.command('stop').description('Stop services for a worktree'))
    .addOption(serviceOption())
    .action(async (options: ServiceCommandOptions, command: Command) => {
      const json = jsonOf(command);
      const serviceNames = normalizeSelection(options.service);
      const runOne = async (
        targetPath: string,
      ): Promise<CommandOutput<{ stopped: boolean }>> => {
        await runtime.engine.stopServices(targetPath, serviceNames, {
          signal: runtime.signal,
        });
        return { data: { stopped: true }, human: `Stopped services for ${targetPath}.` };
      };
      if (options.all === true) {
        await withBulkCommand(state, 'stop', json, runtime, runOne);
      } else {
        await withCommand(state, 'stop', json, () =>
          runOne(options.path ?? process.cwd()),
        );
      }
    });

  program
    .command('restart')
    .description('Restart services for a worktree')
    .addOption(pathOption())
    .addOption(serviceOption())
    .action(async (options: { path?: string; service?: string[] }, command: Command) => {
      const json = jsonOf(command);
      const serviceNames = normalizeSelection(options.service);
      await withCommand(state, 'restart', json, async () => {
        const results = await runtime.engine.restartServices(
          options.path ?? process.cwd(),
          serviceNames,
          { signal: runtime.signal },
        );
        return serviceOutput(results);
      });
    });

  targetOptions(program.command('status').description('Show worktree environment status'))
    .action(async (options: TargetOptions, command: Command) => {
      const json = jsonOf(command);
      const runOne = async (
        targetPath: string,
      ): Promise<CommandOutput<WorktreeEnvironmentStatus>> => {
        const status = await runtime.engine.getStatus(targetPath, { signal: runtime.signal });
        return { data: status, human: formatStatus(status) };
      };
      if (options.all === true) {
        await withBulkCommand(state, 'status', json, runtime, runOne);
      } else {
        await withCommand(state, 'status', json, () =>
          runOne(options.path ?? process.cwd()),
        );
      }
    });

  program
    .command('ports')
    .description('Show allocated ports for a worktree')
    .addOption(pathOption())
    .action(async (options: { path?: string }, command: Command) => {
      const json = jsonOf(command);
      await withCommand(state, 'ports', json, async () => {
        const ports = await runtime.engine.getPorts(options.path ?? process.cwd(), {
          signal: runtime.signal,
        });
        return { data: ports, human: formatPorts(ports) };
      });
    });

  program
    .command('logs')
    .description('Print a service log for a worktree')
    .addOption(pathOption())
    .requiredOption('--service <name>', 'Service name')
    .addOption(
      new Option('--tail <lines>', 'Number of trailing lines to print').argParser(
        parsePositiveInteger,
      ),
    )
    .action(async (options: { path?: string; service: string; tail?: number }, command: Command) => {
      const json = jsonOf(command);
      await withCommand(state, 'logs', json, async () => {
        const logs = await runtime.engine.getServiceLogs(
          options.path ?? process.cwd(),
          options.service,
          {
            ...(options.tail === undefined ? {} : { tail: options.tail }),
            signal: runtime.signal,
          },
        );
        return { data: { service: options.service, logs }, human: logs };
      });
    });

  program
    .command('clean')
    .description('Stop and remove state for stale worktrees')
    .action(async (_options: unknown, command: Command) => {
      const json = jsonOf(command);
      await withCommand(state, 'clean', json, async () => {
        const result: CleanupResult = await runtime.engine.cleanStaleWorktrees(undefined, {
          signal: runtime.signal,
        });
        const ok = result.errors.length === 0;
        const firstError = result.errors[0];
        const exitCode =
          firstError === undefined ? EXIT_CODES.success : exitCodeForErrorCode(firstError.code);
        return {
          data: result,
          human: formatCleanup(result),
          ok,
          exitCode,
          stderr: result.errors.map((error) => `${error.code}: ${error.message}`),
        };
      });
    });

  return program;
}

export async function runCli(argv: readonly string[], runtime: ProgramRuntime): Promise<number> {
  const state: ActionState = { exitCode: EXIT_CODES.success };
  const jsonHint = argv.includes('--json');
  const wantsHelpOrVersion = argv.some((item) =>
    ['-h', '--help', '-V', '--version'].includes(item),
  );
  const hasCommandToken = argv.some((item) => !item.startsWith('-'));
  if (!wantsHelpOrVersion && !hasCommandToken) {
    return writeUsageError(
      jsonHint,
      'gk',
      'no command specified',
      'Run "gk --help".',
    );
  }
  const program = buildProgram(runtime, state);
  program.configureOutput({ outputError: () => undefined });

  try {
    await program.parseAsync([...argv], { from: 'user' });
    return state.exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      if (error.exitCode === 0) {
        return EXIT_CODES.success;
      }
      return writeUsageError(
        jsonHint,
        guessCommandName(argv),
        normalizeUsageMessage(error.message),
      );
    }
    const { document, exitCode } = toCliError(error);
    if (jsonHint) {
      writeJsonEnvelope({ ok: false, command: guessCommandName(argv), error: document });
    } else {
      process.stderr.write(`gk: [${document.code}] ${document.message}\n`);
    }
    return exitCode;
  }
}

