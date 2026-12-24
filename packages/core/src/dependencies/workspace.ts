import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface WorkspaceDirectory {
  /** Relative to the repository root, POSIX separators, "." for the root. */
  relative: string;
  absolute: string;
}

const SKIPPED_DIRECTORIES = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  'coverage',
  'out',
]);

async function readJsonFile(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const text = await fs.readFile(filePath, 'utf8');
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function readWorkspacePatternsFromPackageJson(pkg: Record<string, unknown> | null): string[] {
  if (pkg === null) {
    return [];
  }
  const workspaces = pkg.workspaces;
  if (Array.isArray(workspaces)) {
    return workspaces.filter((entry): entry is string => typeof entry === 'string');
  }
  if (typeof workspaces === 'object' && workspaces !== null) {
    const packages = (workspaces as Record<string, unknown>).packages;
    if (Array.isArray(packages)) {
      return packages.filter((entry): entry is string => typeof entry === 'string');
    }
  }
  return [];
}

/** Minimal reader for the `packages:` list in pnpm-workspace.yaml. */
export function readWorkspacePatternsFromPnpmYaml(yaml: string): string[] {
  const patterns: string[] = [];
  let inPackages = false;
  for (const rawLine of yaml.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '');
    if (/^packages\s*:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages) {
      if (/^\S/.test(line)) {
        // A new top-level key ends the packages block.
        if (line.trim().length > 0) {
          inPackages = false;
        }
        continue;
      }
      const match = /^\s*-\s*(.+?)\s*$/.exec(line);
      if (match?.[1] !== undefined) {
        patterns.push(match[1].replace(/^['"]|['"]$/g, ''));
      }
    }
  }
  return patterns;
}

export async function collectPackageJsonDirs(rootDir: string): Promise<string[]> {
  const result: string[] = [];
  const queue: string[] = [''];
  let visited = 0;
  while (queue.length > 0 && visited < 5000) {
    const relative = queue.shift() ?? '';
    const absolute = relative.length === 0 ? rootDir : path.join(rootDir, relative);
    visited += 1;
    let entries;
    try {
      entries = await fs.readdir(absolute, { withFileTypes: true });
    } catch {
      continue;
    }
    if (entries.some((entry) => entry.isFile() && entry.name === 'package.json')) {
      if (relative.length > 0) {
        result.push(relative.split(path.sep).join('/'));
      }
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIPPED_DIRECTORIES.has(entry.name)) {
        continue;
      }
      queue.push(relative.length === 0 ? entry.name : `${relative}/${entry.name}`);
    }
  }
  return result;
}

/**
 * Finds workspace directories declared by package.json `workspaces` or
 * pnpm-workspace.yaml. Also returns the root directory as ".".
 */
export async function collectWorkspaceDirectories(rootDir: string): Promise<WorkspaceDirectory[]> {
  const rootPkg = await readJsonFile(path.join(rootDir, 'package.json'));
  const patterns = [...readWorkspacePatternsFromPackageJson(rootPkg)];

  try {
    const yaml = await fs.readFile(path.join(rootDir, 'pnpm-workspace.yaml'), 'utf8');
    patterns.push(...readWorkspacePatternsFromPnpmYaml(yaml));
  } catch {
    // No pnpm workspace file.
  }

  const directories: WorkspaceDirectory[] = [{ relative: '.', absolute: rootDir }];
  const positivePatterns = patterns.filter((pattern) => !pattern.startsWith('!'));
  const negativePatterns = patterns.filter((pattern) => pattern.startsWith('!')).map((pattern) => pattern.slice(1));

  if (positivePatterns.length === 0) {
    return directories;
  }

  const candidates = await collectPackageJsonDirs(rootDir);
  for (const relative of candidates) {
    const included = positivePatterns.some((pattern) => path.matchesGlob(relative, pattern));
    const excluded = negativePatterns.some((pattern) => path.matchesGlob(relative, pattern));
    if (included && !excluded) {
      directories.push({ relative, absolute: path.join(rootDir, relative.split('/').join(path.sep)) });
    }
  }
  directories.sort((a, b) => (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0));
  return directories;
}
