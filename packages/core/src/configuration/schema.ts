import { z } from 'zod';

/**
 * Zod schema for .branchdock.json. Unknown keys are rejected so typos
 * fail fast with a clear error instead of being silently ignored.
 */

export const DEFAULT_ENV_COPY = [
  '.env',
  '.env.local',
  '.env.development',
  '.env.development.local',
] as const;

export const DEFAULT_ENV_EXCLUDE = ['.env.production', '.env.*.production'] as const;

export const DEFAULT_GENERATED_ENV_FILE = '.env.worktree.local';

export const packageManagerSchema = z.enum(['auto', 'npm', 'pnpm', 'yarn']);
export type PackageManagerOption = z.output<typeof packageManagerSchema>;

export const dependencyStrategySchema = z.enum(['auto', 'symlink', 'cached-install', 'install']);
export type DependencyStrategyOption = z.output<typeof dependencyStrategySchema>;

export const serviceNameSchema = z
  .string()
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/,
    'Service names must start with a letter or digit and use only letters, digits, "_" or "-" (max 64 characters).',
  );

export const envVariableNameSchema = z
  .string()
  .regex(
    /^[A-Za-z_][A-Za-z0-9_]*$/,
    'Environment variable names must start with a letter or "_" and use only letters, digits, or "_".',
  );

export const portRangeKeySchema = z
  .string()
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/,
    'Port range keys must start with a letter or digit and use only letters, digits, "_" or "-" (max 32 characters).',
  );

/**
 * Rejects NUL bytes, absolute paths, drive-qualified paths, UNC paths, and
 * any path whose segments contain "..".
 */
function hasUnsafePathParts(value: string): boolean {
  if (value.length === 0 || value.includes('\0')) {
    return true;
  }
  if (value.startsWith('/') || value.startsWith('\\')) {
    return true;
  }
  if (/^[A-Za-z]:/.test(value)) {
    return true;
  }
  return value.split(/[\\/]+/).some((part) => part === '..');
}

/**
 * Converts a configured relative path to forward slashes, removes leading
 * "./" segments, and collapses repeated slashes. Does not resolve "..".
 */
export function normalizeRelativePath(value: string): string {
  let result = value.replace(/\\/g, '/');
  while (result.startsWith('./')) {
    result = result.slice(2);
  }
  return result.replace(/\/{2,}/g, '/').replace(/\/$/, '');
}

/** A relative path inside the worktree. "." is allowed (worktree root). */
export const relativeDirectorySchema = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => !hasUnsafePathParts(value), {
    message: 'Path must be relative and must not contain ".." or a drive prefix.',
  });

/**
 * A relative file path or glob pattern inside the worktree.
 * Glob syntax follows Node's path.matchesGlob.
 */
export const relativeFilePatternSchema = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (value) =>
      !hasUnsafePathParts(value) &&
      value !== '.' &&
      value !== './' &&
      !value.endsWith('/') &&
      !value.endsWith('\\'),
    {
      message:
        'Path must be a relative file path or glob pattern inside the worktree. It must not contain "..", start with "/" or a drive letter, or end with a separator.',
    },
  );

const portNumberSchema = z.number().int().min(1024).max(65535);

/** Inclusive [start, end] port range. */
export const portRangeSchema = z
  .tuple([portNumberSchema, portNumberSchema])
  .refine(([start, end]) => start <= end, {
    message: 'Port range start must be less than or equal to range end.',
  });

export type PortRange = z.output<typeof portRangeSchema>;

export const DEFAULT_PORT_RANGES: Readonly<Record<string, readonly [number, number]>> = {
  frontend: [4200, 4299],
  backend: [3000, 3099],
  debug: [9229, 9329],
  default: [4000, 4099],
};

function defaultPortRanges(): Record<string, [number, number]> {
  return Object.fromEntries(
    Object.entries(DEFAULT_PORT_RANGES).map(([key, [start, end]]) => [key, [start, end]]),
  );
}

export const portsConfigSchema = z.strictObject({
  strategy: z.literal('incremental').default('incremental'),
  ranges: z.record(portRangeKeySchema, portRangeSchema).default(defaultPortRanges()),
});

export type PortsConfig = z.output<typeof portsConfigSchema>;

export const environmentConfigSchema = z.strictObject({
  copy: z.array(relativeFilePatternSchema).default([...DEFAULT_ENV_COPY]),
  exclude: z.array(relativeFilePatternSchema).default([...DEFAULT_ENV_EXCLUDE]),
  overwrite: z.boolean().default(false),
  generatedEnvFile: relativeFilePatternSchema.default(DEFAULT_GENERATED_ENV_FILE),
});

export type EnvironmentConfig = z.output<typeof environmentConfigSchema>;

const timeoutMsSchema = z.number().int().min(1).max(600_000);
const intervalMsSchema = z.number().int().min(10).max(60_000);

export const httpHealthCheckSchema = z.strictObject({
  type: z.literal('http'),
  path: z
    .string()
    .min(1)
    .max(2048)
    .refine((value) => value.startsWith('/'), {
      message: 'HTTP health check path must start with "/".',
    })
    .default('/'),
  /** Total time allowed for the probe to pass. Default 30000 ms. */
  timeoutMs: timeoutMsSchema.default(30_000),
  /** Delay between probe attempts. Default 500 ms. */
  intervalMs: intervalMsSchema.default(500),
});

export const tcpHealthCheckSchema = z.strictObject({
  type: z.literal('tcp'),
  timeoutMs: timeoutMsSchema.default(30_000),
  intervalMs: intervalMsSchema.default(500),
});

export const stdoutHealthCheckSchema = z.strictObject({
  type: z.literal('stdout'),
  /** Regular expression matched against new log lines. */
  pattern: z
    .string()
    .min(1)
    .max(500)
    .refine(
      (value) => {
        try {
          new RegExp(value);
          return true;
        } catch {
          return false;
        }
      },
      { message: 'Stdout health check pattern must be a valid regular expression.' },
    ),
  timeoutMs: timeoutMsSchema.default(30_000),
});

export const healthCheckSchema = z.discriminatedUnion('type', [
  httpHealthCheckSchema,
  tcpHealthCheckSchema,
  stdoutHealthCheckSchema,
]);

export type HealthCheckDefinition = z.output<typeof healthCheckSchema>;

export const serviceConfigSchema = z.strictObject({
  name: serviceNameSchema,
  /** Optional group name for organizing services in the UI (e.g. "mcp", "core"). */
  group: z.string().trim().min(1).max(64).optional(),
  directory: relativeDirectorySchema.default('.'),
  /**
   * Command line. It is split into argv without a shell. `${VAR}` placeholders
   * are replaced with engine-provided values such as the allocated port.
   */
  command: z
    .string()
    .min(1)
    .max(4000)
    .refine((value) => value.trim().length > 0, { message: 'Command must not be empty.' }),
  /** Env variable that receives this service's allocated port. Default "PORT". */
  portVariable: envVariableNameSchema.default('PORT'),
  /** Key in ports.ranges. Defaults to the service name, then "default". */
  portRange: portRangeKeySchema.optional(),
  dependsOn: z.array(serviceNameSchema).default([]),
  /** Omit for a process-liveness-only check. */
  healthCheck: healthCheckSchema.optional(),
  /**
   * Extra environment variables for the service process only. Values are
   * passed to the child process and are never written to state.db, events, or
   * engine logs.
   */
  env: z.record(envVariableNameSchema, z.string()).optional(),
});

export type ServiceConfig = z.output<typeof serviceConfigSchema>;

function reportServiceCycles(
  services: readonly ServiceConfig[],
  ctx: z.RefinementCtx,
): void {
  const byName = new Map(services.map((service) => [service.name, service]));
  const visitState = new Map<string, 'visiting' | 'done'>();
  const reported = new Set<string>();

  const visit = (name: string, trail: string[]): void => {
    const state = visitState.get(name);
    if (state === 'done') {
      return;
    }
    if (state === 'visiting') {
      const cycleStart = trail.indexOf(name);
      const cycle = [...trail.slice(cycleStart), name].join(' -> ');
      if (!reported.has(cycle)) {
        reported.add(cycle);
        const index = services.findIndex((service) => service.name === name);
        ctx.addIssue({
          code: 'custom',
          path: ['services', Math.max(index, 0), 'dependsOn'],
          message: `Service dependency cycle: ${cycle}.`,
        });
      }
      return;
    }
    visitState.set(name, 'visiting');
    const service = byName.get(name);
    for (const dependency of service?.dependsOn ?? []) {
      if (byName.has(dependency)) {
        visit(dependency, [...trail, name]);
      }
    }
    visitState.set(name, 'done');
  };

  for (const service of services) {
    visit(service.name, []);
  }
}

export const worktreeManagerConfigSchema = z
  .strictObject({
    /**
     * Reference worktree path. Relative paths resolve from the primary
     * worktree root. Default: the primary worktree.
     */
    referenceWorktree: z
      .string()
      .min(1)
      .max(4096)
      .refine((value) => !value.includes('\0'), {
        message: 'referenceWorktree must not contain NUL bytes.',
      })
      .optional(),
    packageManager: packageManagerSchema.default('auto'),
    dependencyStrategy: dependencyStrategySchema.default('auto'),
    /** Maximum number of running services in one worktree environment. */
    maxConcurrentServices: z.number().int().min(1).max(64).default(12),
    environment: environmentConfigSchema.default({
      copy: [...DEFAULT_ENV_COPY],
      exclude: [...DEFAULT_ENV_EXCLUDE],
      overwrite: false,
      generatedEnvFile: DEFAULT_GENERATED_ENV_FILE,
    }),
    ports: portsConfigSchema.default({
      strategy: 'incremental',
      ranges: defaultPortRanges(),
    }),
    /** Explicit service definitions. Empty means auto-discover from package.json. */
    services: z.array(serviceConfigSchema).max(128).default([]),
  })
  .superRefine((config, ctx) => {
    const seenNames = new Set<string>();

    config.services.forEach((service, index) => {
      if (seenNames.has(service.name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['services', index, 'name'],
          message: `Duplicate service name "${service.name}".`,
        });
      }
      seenNames.add(service.name);

      if (service.portRange !== undefined && !Object.hasOwn(config.ports.ranges, service.portRange)) {
        ctx.addIssue({
          code: 'custom',
          path: ['services', index, 'portRange'],
          message: `Unknown port range "${service.portRange}". Add it to ports.ranges or use one of: ${Object.keys(config.ports.ranges).join(', ')}.`,
        });
      }

      if (service.dependsOn.includes(service.name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['services', index, 'dependsOn'],
          message: `Service "${service.name}" cannot depend on itself.`,
        });
      }

      service.dependsOn.forEach((dependency, dependencyIndex) => {
        if (!seenNames.has(dependency) && !config.services.some((s) => s.name === dependency)) {
          ctx.addIssue({
            code: 'custom',
            path: ['services', index, 'dependsOn', dependencyIndex],
            message: `Service "${service.name}" depends on unknown service "${dependency}".`,
          });
        }
      });
    });

    reportServiceCycles(config.services, ctx);

    const generated = normalizeRelativePath(config.environment.generatedEnvFile);
    const generatedAlsoCopied = config.environment.copy.some(
      (pattern) => normalizeRelativePath(pattern) === generated,
    );
    if (generatedAlsoCopied) {
      ctx.addIssue({
        code: 'custom',
        path: ['environment', 'generatedEnvFile'],
        message: 'generatedEnvFile must not also be listed in environment.copy.',
      });
    }
  });

export type WorktreeManagerConfig = z.output<typeof worktreeManagerConfigSchema>;
export type WorktreeManagerConfigInput = z.input<typeof worktreeManagerConfigSchema>;

/** Fully resolved defaults, equivalent to an empty .branchdock.json. */
export const DEFAULT_CONFIG: WorktreeManagerConfig = worktreeManagerConfigSchema.parse({});

/**
 * Formats Zod issues as a short, line-per-issue message suitable for CLI
 * stderr and MCP tool errors.
 */
export function formatConfigError(error: z.ZodError): string {
  const lines = error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)';
    return `  - ${path}: ${issue.message}`;
  });
  return `Invalid .branchdock.json:\n${lines.join('\n')}`;
}
