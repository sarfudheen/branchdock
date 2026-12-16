import type { Logger, LogFields } from '@worktree-manager/core';

export interface OutputSink {
  appendLine(line: string): void;
}

function formatFields(fields: LogFields | undefined): string {
  if (fields === undefined || Object.keys(fields).length === 0) {
    return '';
  }
  try {
    return ` ${JSON.stringify(fields)}`;
  } catch {
    return '';
  }
}

class OutputLogger implements Logger {
  constructor(
    private readonly output: OutputSink,
    private readonly scope: string = '',
  ) {}

  private write(level: string, message: string, fields?: LogFields): void {
    this.output.appendLine(`[${level}] ${this.scope}${message}${formatFields(fields)}`);
  }

  trace(_message: string, _fields?: LogFields): void {
    // Debug and trace messages stay out of the user-facing output channel.
  }

  debug(_message: string, _fields?: LogFields): void {
    // Debug and trace messages stay out of the user-facing output channel.
  }

  info(message: string, fields?: LogFields): void {
    this.write('info', message, fields);
  }

  warn(message: string, fields?: LogFields): void {
    this.write('warn', message, fields);
  }

  error(message: string, fields?: LogFields): void {
    this.write('error', message, fields);
  }

  fatal(message: string, fields?: LogFields): void {
    this.write('fatal', message, fields);
  }

  child(bindings: LogFields): Logger {
    const entries = Object.entries(bindings)
      .map(([key, value]) => `${key}=${String(value)}`)
      .join(' ');
    return new OutputLogger(this.output, entries.length === 0 ? this.scope : `${this.scope}${entries} `);
  }
}

/** Writes engine diagnostics to the extension output channel, not stdout. */
export function createOutputLogger(output: OutputSink): Logger {
  return new OutputLogger(output);
}
