import { promises as fs } from 'node:fs';
import path from 'node:path';
import { normalizeRelativePath, type EnvironmentConfig } from '../configuration/schema.js';
import { WorktreeManagerError } from '../errors.js';
import { errorMessage, throwIfAborted } from '../util/async.js';
import { isGitPathTracked } from '../worktree/git.js';

const SKIPPED_DIRECTORIES = new Set(['.git', 'node_modules']);
const MAX_WALK_FILES = 5000;

function hasGlobChars(pattern: string): boolean {
  return /[*?[\]{}]/.test(pattern);
}

function matchesPattern(relativePath: string, pattern: string): boolean {
  const normalized = normalizeRelativePath(pattern);
  if (hasGlobChars(normalized)) {
    return path.matchesGlob(relativePath, normalized);
  }
  return relativePath === normalized;
}

async function walkFiles(rootDir: string): Promise<string[]> {
  const files: string[] = [];
  const queue: string[] = [''];
  let visited = 0;
  while (queue.length > 0 && visited < MAX_WALK_FILES) {
    const relativeDir = queue.shift() ?? '';
    const absoluteDir = relativeDir.length === 0 ? rootDir : path.join(rootDir, ...relativeDir.split('/'));
    let entries;
    try {
      entries = await fs.readdir(absoluteDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited += 1;
      if (visited > MAX_WALK_FILES) {
        break;
      }
      const relative = relativeDir.length === 0 ? entry.name : `${relativeDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) {
          queue.push(relative);
        }
      } else if (entry.isFile()) {
        files.push(relative);
      }
    }
  }
  return files;
}

async function lstatOrNull(targetPath: string) {
  try {
    return await fs.lstat(targetPath);
  } catch {
    return null;
  }
}

export interface CopyEnvironmentParams {
  targetPath: string;
  referencePath: string;
  environment: EnvironmentConfig;
  signal?: AbortSignal;
}

export interface CopiedEnvironmentResult {
  copiedFiles: string[];
  skippedFiles: { file: string; reason: 'excluded' | 'exists' | 'missing' | 'not-regular-file' }[];
}

/**
 * Copies configured env files from the reference worktree. Never modifies the
 * reference worktree and never overwrites target files unless configured.
 */
export async function copyEnvironmentFiles(
  params: CopyEnvironmentParams,
): Promise<CopiedEnvironmentResult> {
  const { targetPath, referencePath, environment, signal } = params;
  const generatedPath = normalizeRelativePath(environment.generatedEnvFile);
  const copiedFiles: string[] = [];
  const skippedFiles: CopiedEnvironmentResult['skippedFiles'] = [];
  const candidates = new Set<string>();
  let walkedFiles: string[] | null = null;

  for (const pattern of environment.copy) {
    throwIfAborted(signal);
    const normalized = normalizeRelativePath(pattern);
    if (hasGlobChars(normalized)) {
      walkedFiles ??= await walkFiles(referencePath);
      const matches = walkedFiles.filter((file) => matchesPattern(file, normalized));
      if (matches.length === 0) {
        skippedFiles.push({ file: normalized, reason: 'missing' });
      }
      for (const match of matches) {
        candidates.add(match);
      }
    } else {
      const stats = await lstatOrNull(path.join(referencePath, ...normalized.split('/')));
      if (stats === null) {
        skippedFiles.push({ file: normalized, reason: 'missing' });
      } else if (!stats.isFile()) {
        skippedFiles.push({ file: normalized, reason: 'not-regular-file' });
      } else {
        candidates.add(normalized);
      }
    }
  }

  for (const relative of [...candidates].sort()) {
    throwIfAborted(signal);
    if (relative === generatedPath) {
      skippedFiles.push({ file: relative, reason: 'excluded' });
      continue;
    }
    if (environment.exclude.some((pattern) => matchesPattern(relative, pattern))) {
      skippedFiles.push({ file: relative, reason: 'excluded' });
      continue;
    }

    const sourcePath = path.join(referencePath, ...relative.split('/'));
    const sourceStats = await lstatOrNull(sourcePath);
    if (sourceStats === null) {
      skippedFiles.push({ file: relative, reason: 'missing' });
      continue;
    }
    if (!sourceStats.isFile()) {
      skippedFiles.push({ file: relative, reason: 'not-regular-file' });
      continue;
    }

    const targetFile = path.join(targetPath, ...relative.split('/'));
    const targetStats = await lstatOrNull(targetFile);
    if (targetStats !== null) {
      if (!environment.overwrite) {
        skippedFiles.push({ file: relative, reason: 'exists' });
        continue;
      }
      if (!targetStats.isFile()) {
        skippedFiles.push({ file: relative, reason: 'not-regular-file' });
        continue;
      }
    }

    await fs.mkdir(path.dirname(targetFile), { recursive: true });
    await fs.copyFile(sourcePath, targetFile);
    try {
      await fs.chmod(targetFile, sourceStats.mode & 0o777);
    } catch {
      // Permission preservation is best effort on platforms without POSIX modes.
    }
    copiedFiles.push(relative);
  }

  return { copiedFiles, skippedFiles };
}

// ------------------------------------------------------------ generated file

export interface GeneratedEnvService {
  name: string;
  portVariable: string;
  port: number | null;
}

export interface GeneratedEnvInput {
  worktreeId: string;
  worktreePath: string;
  branch: string | null;
  services: readonly GeneratedEnvService[];
}

export interface GeneratedEnvVariable {
  name: string;
  value: string;
}

export function servicePortVariableName(serviceName: string): string {
  return `WORKTREE_MANAGER_${serviceName.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase()}_PORT`;
}

function escapeDotenvValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
}

/**
 * Builds the variable list for the generated env file. A bare portVariable is
 * written only when it is unique among the worktree's services; namespaced
 * WORKTREE_MANAGER_<SERVICE>_PORT entries are always written.
 */
export function buildGeneratedEnvVariables(input: GeneratedEnvInput): GeneratedEnvVariable[] {
  const variables: GeneratedEnvVariable[] = [
    { name: 'WORKTREE_MANAGER_WORKTREE_ID', value: input.worktreeId },
    { name: 'WORKTREE_MANAGER_WORKTREE_PATH', value: input.worktreePath },
    { name: 'WORKTREE_MANAGER_BRANCH', value: input.branch ?? '' },
  ];

  const portVariableCounts = new Map<string, number>();
  for (const service of input.services) {
    if (service.port !== null) {
      portVariableCounts.set(service.portVariable, (portVariableCounts.get(service.portVariable) ?? 0) + 1);
    }
  }

  for (const service of input.services) {
    if (service.port === null) {
      continue;
    }
    variables.push({ name: servicePortVariableName(service.name), value: String(service.port) });
    if (portVariableCounts.get(service.portVariable) === 1) {
      variables.push({ name: service.portVariable, value: String(service.port) });
    }
  }
  return variables;
}

export function renderGeneratedEnvContent(
  variables: readonly GeneratedEnvVariable[],
  generatedAt: string,
): string {
  const lines = variables.map((variable) => `${variable.name}="${escapeDotenvValue(variable.value)}"`);
  lines.push(`WORKTREE_MANAGER_GENERATED_AT="${escapeDotenvValue(generatedAt)}"`);
  return `${lines.join('\n')}\n`;
}

function withoutTimestamp(content: string): string {
  return content
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('WORKTREE_MANAGER_GENERATED_AT='))
    .join('\n');
}

export interface WriteGeneratedEnvParams {
  worktreePath: string;
  commonDir: string;
  generatedEnvFile: string;
  variables: readonly GeneratedEnvVariable[];
  now: () => Date;
}

export interface WriteGeneratedEnvResult {
  generatedEnvFile: string;
  variables: string[];
  gitExcludeUpdated: boolean;
  changed: boolean;
}

async function ensureGitExclude(commonDir: string, relativeFile: string): Promise<boolean> {
  const infoDir = path.join(commonDir, 'info');
  const excludePath = path.join(infoDir, 'exclude');
  const pattern = `/${normalizeRelativePath(relativeFile)}`;
  let existing = '';
  try {
    existing = await fs.readFile(excludePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
  const alreadyListed = existing.split(/\r?\n/).some((line) => line.trim() === pattern);
  if (alreadyListed) {
    return false;
  }
  await fs.mkdir(infoDir, { recursive: true });
  const prefix = existing.length === 0 || existing.endsWith('\n') ? existing : `${existing}\n`;
  await fs.writeFile(excludePath, `${prefix}${pattern}\n`, 'utf8');
  return true;
}

/**
 * Writes the generated env override file atomically and adds it to
 * .git/info/exclude. A tracked generated file is rejected.
 */
export async function writeGeneratedEnvFile(
  params: WriteGeneratedEnvParams,
): Promise<WriteGeneratedEnvResult> {
  const relative = normalizeRelativePath(params.generatedEnvFile);
  const targetFile = path.join(params.worktreePath, ...relative.split('/'));

  if (await isGitPathTracked(params.worktreePath, relative)) {
    throw new WorktreeManagerError(
      'ENV_GENERATED_FILE_TRACKED',
      `The generated env file "${relative}" is tracked by Git. Choose another environment.generatedEnvFile path or untrack it.`,
      { details: { file: relative } },
    );
  }

  const variables = params.variables.map((variable) => variable.name);
  let finalContent = renderGeneratedEnvContent(params.variables, params.now().toISOString());
  let changed = true;
  try {
    const existing = await fs.readFile(targetFile, 'utf8');
    if (withoutTimestamp(existing) === withoutTimestamp(finalContent)) {
      // Keep the previous timestamp so repeated prepares do not modify the file.
      finalContent = existing;
      changed = false;
    }
  } catch {
    // No existing file.
  }

  if (changed) {
    await fs.mkdir(path.dirname(targetFile), { recursive: true });
    const tempFile = `${targetFile}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    try {
      await fs.writeFile(tempFile, finalContent, { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tempFile, targetFile);
      try {
        await fs.chmod(targetFile, 0o600);
      } catch {
        // Best effort on platforms without POSIX modes.
      }
    } catch (error) {
      await fs.rm(tempFile, { force: true }).catch(() => undefined);
      throw new WorktreeManagerError(
        'STATE_ERROR',
        `Could not write generated env file "${relative}": ${errorMessage(error)}`,
        { cause: error },
      );
    }
  }

  const gitExcludeUpdated = await ensureGitExclude(params.commonDir, relative);
  return { generatedEnvFile: relative, variables, gitExcludeUpdated, changed };
}
