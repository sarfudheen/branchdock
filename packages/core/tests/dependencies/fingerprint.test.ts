import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  computeDependencyFingerprint,
  detectNativeAddons,
  detectPackageManager,
} from '../../src/dependencies/fingerprint.js';
import {
  collectWorkspaceDirectories,
  readWorkspacePatternsFromPnpmYaml,
} from '../../src/dependencies/workspace.js';

let tempDir: string;

beforeEach(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wtm-fingerprint-'));
});

afterEach(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

async function write(relative: string, content: string): Promise<void> {
  const file = path.join(tempDir, ...relative.split('/'));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, 'utf8');
}

describe('detectPackageManager', () => {
  it('uses packageManager field before lockfiles', async () => {
    await write('package.json', JSON.stringify({ name: 'app', packageManager: 'pnpm@12.29.0' }));
    await write('package-lock.json', '{}');
    await write('pnpm-lock.yaml', 'lockfileVersion: 9');
    const detection = await detectPackageManager(tempDir, 'auto');
    expect(detection).toMatchObject({
      packageManager: 'pnpm',
      lockfile: 'pnpm-lock.yaml',
      detectedFrom: 'packageManager-field',
      yarnBerry: false,
    });
  });

  it('detects yarn classic and berry', async () => {
    await write('yarn.lock', '# yarn lockfile v1');
    const classic = await detectPackageManager(tempDir, 'auto');
    expect(classic).toMatchObject({ packageManager: 'yarn', lockfile: 'yarn.lock', yarnBerry: false });

    await write('.yarnrc.yml', 'nodeLinker: node-modules');
    const berry = await detectPackageManager(tempDir, 'auto');
    expect(berry.yarnBerry).toBe(true);
  });

  it('detects npm from package-lock.json and falls back to npm', async () => {
    await write('package-lock.json', '{}');
    expect(await detectPackageManager(tempDir, 'auto')).toMatchObject({
      packageManager: 'npm',
      lockfile: 'package-lock.json',
      detectedFrom: 'lockfile',
    });

    await fs.rm(path.join(tempDir, 'package-lock.json'));
    expect(await detectPackageManager(tempDir, 'auto')).toMatchObject({
      packageManager: 'npm',
      lockfile: null,
      detectedFrom: 'default',
    });
  });

  it('lets the configured package manager override detection', async () => {
    await write('package.json', JSON.stringify({ packageManager: 'pnpm@12.29.0' }));
    await write('pnpm-lock.yaml', 'lockfileVersion: 9');
    const detection = await detectPackageManager(tempDir, 'yarn');
    expect(detection.packageManager).toBe('yarn');
    expect(detection.detectedFrom).toBe('config');
    expect(detection.lockfile).toBeNull();
  });
});

describe('computeDependencyFingerprint', () => {
  it('is stable for identical content and changes when the lockfile or platform changes', async () => {
    await write('package.json', JSON.stringify({ name: 'app', version: '1.0.0' }));
    await write('package-lock.json', JSON.stringify({ lockfileVersion: 3 }));
    const detection = await detectPackageManager(tempDir, 'auto');

    const first = await computeDependencyFingerprint(tempDir, detection, {
      nodeMajor: 24,
      platform: 'linux',
      arch: 'x64',
    });
    const second = await computeDependencyFingerprint(tempDir, detection, {
      nodeMajor: 24,
      platform: 'linux',
      arch: 'x64',
    });
    expect(first).toEqual(second);

    const otherPlatform = await computeDependencyFingerprint(tempDir, detection, {
      nodeMajor: 24,
      platform: 'win32',
      arch: 'x64',
    });
    expect(otherPlatform.combined).not.toBe(first.combined);
    expect(otherPlatform.manifestHash).toBe(first.manifestHash);

    await write('package-lock.json', JSON.stringify({ lockfileVersion: 3, changed: true }));
    const changed = await computeDependencyFingerprint(tempDir, detection, {
      nodeMajor: 24,
      platform: 'linux',
      arch: 'x64',
    });
    expect(changed.lockfileHash).not.toBe(first.lockfileHash);
    expect(changed.combined).not.toBe(first.combined);
  });

  it('includes workspace package manifests in the fingerprint', async () => {
    await write(
      'package.json',
      JSON.stringify({ name: 'mono', workspaces: ['packages/*'], packageManager: 'pnpm@12.29.0' }),
    );
    await write('packages/web/package.json', JSON.stringify({ name: 'web', version: '1.0.0' }));
    await write('packages/api/package.json', JSON.stringify({ name: 'api', version: '1.0.0' }));
    const detection = await detectPackageManager(tempDir, 'auto');
    const before = await computeDependencyFingerprint(tempDir, detection);
    await write('packages/api/package.json', JSON.stringify({ name: 'api', version: '1.1.0' }));
    const after = await computeDependencyFingerprint(tempDir, detection);
    expect(after.manifestHash).not.toBe(before.manifestHash);
  });

  it('produces the same fingerprint across LF and CRLF line endings', async () => {
    await write('package.json', '{\n  "name": "app",\n  "version": "1.0.0"\n}\n');
    await write('package-lock.json', '{\n  "lockfileVersion": 3\n}\n');
    const detection = await detectPackageManager(tempDir, 'auto');
    const lf = await computeDependencyFingerprint(tempDir, detection, {
      nodeMajor: 24,
      platform: 'win32',
      arch: 'x64',
    });

    await write('package.json', '{\r\n  "name": "app",\r\n  "version": "1.0.0"\r\n}\r\n');
    await write('package-lock.json', '{\r\n  "lockfileVersion": 3\r\n}\r\n');
    const crlf = await computeDependencyFingerprint(tempDir, detection, {
      nodeMajor: 24,
      platform: 'win32',
      arch: 'x64',
    });
    expect(crlf).toEqual(lf);
  });
});

describe('workspace discovery', () => {
  it('reads pnpm-workspace.yaml package patterns', () => {
    const yaml = [
      'packages:',
      "  - 'packages/*'",
      '  - "apps/web"',
      '  - "!**/test/**" # comment',
      'onlyBuiltDependencies:',
      '  - esbuild',
    ].join('\n');
    expect(readWorkspacePatternsFromPnpmYaml(yaml)).toEqual(['packages/*', 'apps/web', '!**/test/**']);
  });

  it('collects workspace directories from package.json workspaces and pnpm-workspace.yaml', async () => {
    await write('package.json', JSON.stringify({ name: 'mono', workspaces: ['apps/*'] }));
    await write('apps/web/package.json', JSON.stringify({ name: 'web' }));
    await write('packages/api/package.json', JSON.stringify({ name: 'api' }));
    await write('node_modules/ignored/package.json', JSON.stringify({ name: 'ignored' }));
    await write('pnpm-workspace.yaml', 'packages:\n  - packages/*\n');
    const dirs = await collectWorkspaceDirectories(tempDir);
    expect(dirs.map((dir) => dir.relative)).toEqual(['.', 'apps/web', 'packages/api']);
  });
});

describe('detectNativeAddons', () => {
  it('detects binding.gyp and native tooling in manifests', async () => {
    await write('package.json', JSON.stringify({ name: 'app' }));
    expect(await detectNativeAddons(tempDir, null)).toBe(false);

    await write('package.json', JSON.stringify({ name: 'app', dependencies: { 'node-gyp-build': '^1.0.0' } }));
    expect(await detectNativeAddons(tempDir, null)).toBe(true);

    await write('package.json', JSON.stringify({ name: 'app' }));
    await write('binding.gyp', '{}');
    expect(await detectNativeAddons(tempDir, null)).toBe(true);
  });

  it('detects compiled .node binaries in reference node_modules', async () => {
    await write('package.json', JSON.stringify({ name: 'app' }));
    const nodeModules = path.join(tempDir, 'node_modules');
    await write('node_modules/pkg/package.json', '{}');
    expect(await detectNativeAddons(tempDir, nodeModules)).toBe(false);
    await write('node_modules/pkg/build/addon.node', 'binary');
    expect(await detectNativeAddons(tempDir, nodeModules)).toBe(true);
  });
});
