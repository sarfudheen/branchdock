import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('VS Code extension packaging', () => {
  it('has the required marketplace metadata and entry point', async () => {
    const raw = await fs.readFile(path.join(packageDir, 'package.json'), 'utf8');
    const pkg = JSON.parse(raw) as {
      name: string;
      version: string;
      main: string;
      engines: { vscode: string };
      publisher: string;
      icon: string;
      contributes: { commands: unknown[] };
    };

    expect(pkg.name).toBe('grovekeeper');
    const versionParts = pkg.version.split('.');
    expect(versionParts).toHaveLength(3);
    expect(versionParts.every((part) => part.length > 0 && [...part].every((ch) => ch >= '0' && ch <= '9'))).toBe(true);
    expect(pkg.main).toBe('./dist/extension.js');
    expect(pkg.engines.vscode).toBe('^1.121.0');
    expect(pkg.publisher).toBe('grovekeeper');
    expect(pkg.icon).toBe('media/logo.png');
    expect(pkg.contributes.commands).toHaveLength(12);
  });

  it('keeps vscode external and bundles Core into the CommonJS output', async () => {
    const bundle = await fs.readFile(path.join(packageDir, 'dist/extension.js'), 'utf8');

    expect(bundle).toContain('require("vscode")');
    expect(bundle).not.toContain('require("@grovekeeper/core")');
    expect(bundle).toContain('WorktreeEnvironmentEngine');
  });

  it('ships only the runtime bundle and assets', async () => {
    await expect(fs.access(path.join(packageDir, '.vscodeignore'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(packageDir, 'media/icon.svg'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(packageDir, 'media/logo.png'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(packageDir, 'dist/extension.js'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(packageDir, 'dist/extension.js.map'))).resolves.toBeUndefined();
  });

  it('avoids broken relative links in the package README', async () => {
    const readme = await fs.readFile(path.join(packageDir, 'README.md'), 'utf8');
    expect(readme).not.toContain('](../../');
    expect(readme).not.toContain('](../');
  });
});