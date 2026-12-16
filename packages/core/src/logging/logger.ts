import { pino, type Logger as PinoInstance } from 'pino';
import type { Logger, LogFields, LogLevel } from './types.js';

export interface CreateLoggerOptions {
  level?: LogLevel;
  /** Defaults to process.stderr (fd 2). Never stdout. */
  destination?: NodeJS.WritableStream;
}

class PinoLoggerAdapter implements Logger {
  constructor(private readonly inner: PinoInstance) {}

  trace(message: string, fields?: LogFields): void {
    this.inner.trace(fields ?? {}, message);
  }

  debug(message: string, fields?: LogFields): void {
    this.inner.debug(fields ?? {}, message);
  }

  info(message: string, fields?: LogFields): void {
    this.inner.info(fields ?? {}, message);
  }

  warn(message: string, fields?: LogFields): void {
    this.inner.warn(fields ?? {}, message);
  }

  error(message: string, fields?: LogFields): void {
    this.inner.error(fields ?? {}, message);
  }

  fatal(message: string, fields?: LogFields): void {
    this.inner.fatal(fields ?? {}, message);
  }

  child(bindings: LogFields): Logger {
    return new PinoLoggerAdapter(this.inner.child(bindings));
  }
}

/**
 * Creates the structured engine logger. Diagnostics go to stderr only so CLI
 * JSON on stdout is never polluted.
 */
export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const level: LogLevel = options.level ?? 'warn';
  const destination =
    options.destination ?? pino.destination({ dest: 2, sync: true, mkdir: false });
  const instance = pino(
    {
      level,
      base: undefined,
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    destination,
  );
  return new PinoLoggerAdapter(instance);
}

/** Logger that discards everything. Useful for tests. */
export function createSilentLogger(): Logger {
  return createLogger({ level: 'silent' });
}
