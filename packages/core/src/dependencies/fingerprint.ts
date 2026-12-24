import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { DependencyFingerprint, PackageManager } from './types.js';
import { collectWorkspaceDirectories } from './workspace.js';

export interface PackageManagerDetection {
  packageManager: PackageManager;
  yarnBerry: boolean;
  /** Lockfile name at the repository root, or null when none exists. */
  lockfile: string | null;
  detectedFrom: 'config' | 'packageManager-field' | 'lockfile' | 'default';
}

export const LOCKFILES: Record<PackageManager, string> = {
  pnpm: 'pnpm-lock.yaml',
  yarn: 'yarn.lock',
  npm: 'package-lock.json',
};

const LOCKFILE_DETECTION_ORDER: { file: string; manager: PackageManager }[] = [
  { file: 'pnpm-lock.yaml', manager: 'pnpm' },
  { file: 'yarn.lock', manager: 'yarn' },
  { file: 'package-lock.json', manager: 'npm' },
];

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readTextIfExists(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

function parsePackageManagerField(raw: unknown): { manager: PackageManager; version: string } | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const match = /^(npm|pnpm|yarn)@(.+)$/.exec(raw.trim());
  if (!match?.[1] || !match[2]) {
    return null;
  }
  return { manager: match[1] as PackageManager, version: match[2] };
}

function isYarnBerry(version: string | null): boolean {
  if (version === null) {
    return false;
  }
  const major = Number.parseInt(version.split('.')[0] ?? '', 10);
  return Number.isFinite(major) && major >= 2;
}

export async function detectPackageManager(
  rootDir: string,
  configured: 'auto' | PackageManager,
): Promise<PackageManagerDetection> {
  const pkgText = await readTextIfExists(path.join(rootDir, 'package.json'));
  let field: { manager: PackageManager; version: string } | null = null;
  if (pkgText !== null) {
    try {
      const pkg = JSON.parse(pkgText) as Record<string, unknown>;
      field = parsePackageManagerField(pkg.packageManager);
    } catch {
      field = null;
    }
  }

  const presentLockfiles = new Set<PackageManager>();
  for (const candidate of LOCKFILE_DETECTION_ORDER) {
    if (await fileExists(path.join(rootDir, candidate.file))) {
      presentLockfiles.add(candidate.manager);
    }
  }
  const yarnrc = await fileExists(path.join(rootDir, '.yarnrc.yml'));
  const yarnReleases = await fileExists(path.join(rootDir, '.yarn', 'releases'));

  const finish = (
    manager: PackageManager,
    detectedFrom: PackageManagerDetection['detectedFrom'],
  ): PackageManagerDetection => ({
    packageManager: manager,
    yarnBerry:
      manager === 'yarn' &&
      (yarnrc || yarnReleases || isYarnBerry(manager === field?.manager ? (field?.version ?? null) : null)),
    lockfile: presentLockfiles.has(manager) ? LOCKFILES[manager] : null,
    detectedFrom,
  });

  if (configured !== 'auto') {
    return finish(configured, 'config');
  }
  if (field !== null) {
    return finish(field.manager, 'packageManager-field');
  }
  for (const candidate of LOCKFILE_DETECTION_ORDER) {
    if (presentLockfiles.has(candidate.manager)) {
      return finish(candidate.manager, 'lockfile');
    }
  }
  return finish('npm', 'default');
}

export interface FingerprintOverrides {
  nodeMajor?: number;
  platform?: NodeJS.Platform;
  arch?: string;
}

function sha256(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

function normalizeLineEndings(content: string): string {
  return content.replace(/\r\n/g, '\n');
}

const MANIFEST_CONFIG_FILES = ['pnpm-workspace.yaml', '.npmrc', '.yarnrc.yml'];

/**
 * Hashes every file that can change the installed dependency tree:
 * package.json files of the root and workspace packages, workspace config,
 * package manager config, the lockfile, and runtime identity fields.
 */
export async function computeDependencyFingerprint(
  rootDir: string,
  detection: PackageManagerDetection,
  overrides: FingerprintOverrides = {},
): Promise<DependencyFingerprint> {
  const workspaces = await collectWorkspaceDirectories(rootDir);
  const relativeFiles = new Set<string>();

  for (const workspace of workspaces) {
    const relative =
      workspace.relative === '.' ? 'package.json' : `${workspace.relative}/package.json`;
    relativeFiles.add(relative);
  }
  for (const file of MANIFEST_CONFIG_FILES) {
    relativeFiles.add(file);
  }

  const entries: string[] = [];
  for (const relative of [...relativeFiles].sort()) {
    const content = await readTextIfExists(path.join(rootDir, ...relative.split('/')));
    if (content !== null) {
      entries.push(`${relative}:${sha256(normalizeLineEndings(content))}`);
    }
  }
  const manifestHash = sha256(entries.join('\n'));

  const lockfile = detection.lockfile;
  const lockfileText = lockfile === null ? null : await readTextIfExists(path.join(rootDir, lockfile));
  const lockfileHash = lockfileText === null ? null : sha256(normalizeLineEndings(lockfileText));

  const nodeMajor = overrides.nodeMajor ?? Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  const platform = overrides.platform ?? process.platform;
  const arch = overrides.arch ?? process.arch;

  const combined = sha256(
    JSON.stringify({
      version: 1,
      packageManager: detection.packageManager,
      nodeMajor,
      platform,
      arch,
      lockfile,
      lockfileHash,
      manifestHash,
    }),
  );

  return {
    packageManager: detection.packageManager,
    nodeMajor,
    platform,
    arch,
    lockfile,
    lockfileHash,
    manifestHash,
    combined,
  };
}

const NATIVE_DEPENDENCY_HINTS = new Set([
  'node-gyp',
  'node-pre-gyp',
  '@mapbox/node-pre-gyp',
  'prebuild-install',
  'node-addon-api',
  'nan',
  'node-gyp-build',
]);

async function manifestsDeclareNativeTooling(rootDir: string): Promise<boolean> {
  const workspaces = await collectWorkspaceDirectories(rootDir);
  for (const workspace of workspaces) {
    if (await fileExists(path.join(workspace.absolute, 'binding.gyp'))) {
      return true;
    }
    const text = await readTextIfExists(path.join(workspace.absolute, 'package.json'));
    if (text === null) {
      continue;
    }
    try {
      const pkg = JSON.parse(text) as Record<string, unknown>;
      for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        const deps = pkg[section];
        if (typeof deps !== 'object' || deps === null) {
          continue;
        }
        for (const name of Object.keys(deps)) {
          if (NATIVE_DEPENDENCY_HINTS.has(name)) {
            return true;
          }
        }
      }
    } catch {
      // Ignore malformed package.json for the heuristic.
    }
  }
  return false;
}

/** Bounded scan for compiled .node binaries inside node_modules. */
async function nodeModulesContainNodeBinaries(nodeModulesDir: string): Promise<boolean> {
  const queue: { dir: string; depth: number }[] = [{ dir: nodeModulesDir, depth: 0 }];
  let visited = 0;
  while (queue.length > 0 && visited < 3000) {
    const current = queue.shift();
    if (current === undefined || current.depth > 5) {
      continue;
    }
    visited += 1;
    let entries;
    try {
      entries = await fs.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isFile() && entry.name.endsWith('.node')) {
        return true;
      }
      if (entry.isDirectory()) {
        queue.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 });
      }
    }
  }
  return false;
}

/**
 * Conservative native addon heuristic. A false positive only makes `auto`
 * choose cached-install, which is safe.
 */
export async function detectNativeAddons(
  rootDir: string,
  referenceNodeModulesDir: string | null,
): Promise<boolean> {
  if (await manifestsDeclareNativeTooling(rootDir)) {
    return true;
  }
  if (referenceNodeModulesDir === null) {
    return false;
  }
  try {
    const stat = await fs.lstat(referenceNodeModulesDir);
    if (!stat.isDirectory() && !stat.isSymbolicLink()) {
      return false;
    }
  } catch {
    return false;
  }
  return nodeModulesContainNodeBinaries(referenceNodeModulesDir);
}

