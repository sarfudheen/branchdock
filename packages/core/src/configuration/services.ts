import { promises as fs } from 'node:fs';
import path from 'node:path';
import { WorktreeManagerError } from '../errors.js';
import type { PackageManager } from '../dependencies/types.js';
import {
  collectPackageJsonDirs,
  collectWorkspaceDirectories,
  type WorkspaceDirectory,
} from '../dependencies/workspace.js';
import type { HealthCheckDefinition, WorktreeManagerConfig } from './schema.js';

export const AUTO_DISCOVERED_SCRIPTS = ['dev', 'start', 'serve', 'storybook'] as const;

/**
 * A resolved service definition held in engine memory. `env` values are never
 * persisted to state.db or emitted in events.
 */
export interface ResolvedServiceDefinition {
  name: string;
  group?: string;
  directory: string;
  command: string;
  portVariable: string;
  portRange?: string;
  dependsOn: string[];
  healthCheck: HealthCheckDefinition | null;
  env?: Record<string, string>;
  source: 'config' | 'package-json';
}

const SERVICE_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

function sanitizeServiceName(value: string, fallback: string): string {
  const cleaned = value
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^[^a-zA-Z0-9]+/, '')
    .slice(0, 64);
  return SERVICE_NAME_PATTERN.test(cleaned) ? cleaned : fallback;
}

function uniqueName(base: string, used: Set<string>): string {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${base.slice(0, 60)}-${suffix}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  throw new WorktreeManagerError('CONFIG_INVALID', `Could not create a unique service name from "${base}".`);
}

async function readPackageJson(dir: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Resolves explicit services from config, or discovers package.json scripts
 * when the config has no services.
 */
export async function resolveServiceDefinitions(
  config: WorktreeManagerConfig,
  worktreePath: string,
  packageManager: PackageManager,
): Promise<ResolvedServiceDefinition[]> {
  if (config.services.length > 0) {
    return config.services.map((service) => ({
      name: service.name,
      ...(service.group === undefined ? {} : { group: service.group }),
      directory: service.directory,
      command: service.command,
      portVariable: service.portVariable,
      ...(service.portRange === undefined ? {} : { portRange: service.portRange }),
      dependsOn: [...service.dependsOn],
      healthCheck: service.healthCheck ?? null,
      ...(service.env === undefined ? {} : { env: { ...service.env } }),
      source: 'config' as const,
    }));
  }

  const workspaces = await collectWorkspaceDirectories(worktreePath);
  const usedNames = new Set<string>();
  const services: ResolvedServiceDefinition[] = [];

  const scanDirectories = async (directories: readonly WorkspaceDirectory[]): Promise<void> => {
    for (const workspace of directories) {
      const pkg = await readPackageJson(workspace.absolute);
      if (pkg === null) {
        continue;
      }
      const scripts = pkg.scripts;
      if (typeof scripts !== 'object' || scripts === null) {
        continue;
      }
      const packageName = typeof pkg.name === 'string' ? pkg.name : '';
      const isRoot = workspace.relative === '.';
      const dirLabel = isRoot ? '' : (workspace.relative.split('/').pop() ?? 'workspace');

      for (const script of AUTO_DISCOVERED_SCRIPTS) {
        if (!Object.hasOwn(scripts, script)) {
          continue;
        }
        let baseName: string;
        if (isRoot) {
          baseName = script;
        } else {
          baseName = sanitizeServiceName(`${dirLabel}-${script}`, `${script}-service`);
          if (usedNames.has(baseName) && packageName.length > 0) {
            baseName = sanitizeServiceName(`${packageName}-${script}`, baseName);
          }
        }
        const name = uniqueName(baseName, usedNames);
        services.push({
          name,
          directory: workspace.relative,
          command: `${packageManager} run ${script}`,
          portVariable: 'PORT',
          dependsOn: [],
          healthCheck: null,
          source: 'package-json',
        });
      }
    }
  };

  await scanDirectories(workspaces);

  // Fallback for multi-folder repos (e.g. backend/ and frontend/) without workspaces config.
  if (services.length === 0) {
    const known = new Set(workspaces.map((entry) => entry.relative));
    const subdirs = (await collectPackageJsonDirs(worktreePath))
      .filter((relative) => !known.has(relative))
      .sort()
      .map((relative) => ({
        relative,
        absolute: path.join(worktreePath, ...relative.split('/')),
      }));
    await scanDirectories(subdirs);
  }

  return services;
}

/** Resolves which key in ports.ranges applies to a service. */
export function resolvePortRangeKey(
  serviceName: string,
  portRange: string | undefined,
  ranges: Record<string, readonly [number, number]>,
): string {
  if (portRange !== undefined) {
    if (!Object.hasOwn(ranges, portRange)) {
      throw new WorktreeManagerError(
        'CONFIG_INVALID',
        `Unknown port range "${portRange}" for service "${serviceName}".`,
      );
    }
    return portRange;
  }
  if (Object.hasOwn(ranges, serviceName)) {
    return serviceName;
  }
  if (Object.hasOwn(ranges, 'default')) {
    return 'default';
  }
  throw new WorktreeManagerError(
    'CONFIG_INVALID',
    `Service "${serviceName}" has no portRange and ports.ranges has no "${serviceName}" or "default" key.`,
  );
}
