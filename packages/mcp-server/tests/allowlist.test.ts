import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  isPathInsideRoots,
  loadAllowedRoots,
  resolveAllowedPath,
} from '../src/allowlist.js';

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) {
      await cleanup().catch(() => undefined);
    }
  }
});

async function tempDir(prefix = 'wtm-allow-'): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

describe('MCP allowlist', () => {
  it('refuses an unset, empty, relative, missing, or non-directory root', async () => {
    await expect(loadAllowedRoots(undefined)).rejects.toThrow('WORKTREE_MANAGER_ALLOWED_ROOTS');
    await expect(loadAllowedRoots('')).rejects.toThrow('WORKTREE_MANAGER_ALLOWED_ROOTS');
    await expect(loadAllowedRoots(`${path.delimiter}${path.delimiter}`)).rejects.toThrow(
      'WORKTREE_MANAGER_ALLOWED_ROOTS',
    );
    await expect(loadAllowedRoots('relative/root')).rejects.toThrow('absolute');

    const dir = await tempDir();
    const missing = path.join(dir, 'missing');
    await expect(loadAllowedRoots(missing)).rejects.toThrow('cannot be resolved');

    const file = path.join(dir, 'file.txt');
    await fs.writeFile(file, 'x', 'utf8');
    await expect(loadAllowedRoots(file)).rejects.toThrow('not a directory');
  });

  it('parses multiple roots, trims entries, and canonicalizes paths', async () => {
    const first = await tempDir();
    const second = await tempDir();
    const raw = ` ${first}${path.delimiter}${second} `;
    const allowed = await loadAllowedRoots(raw);
    expect(allowed.roots).toEqual([first, second]);
  });

  it('allows paths inside a root and rejects siblings, traversal, and symlink escapes', async () => {
    const root = await tempDir();
    const inside = path.join(root, 'project');
    await fs.mkdir(path.join(inside, 'nested'), { recursive: true });
    const sibling = `${root}-sibling`;
    await fs.mkdir(sibling, { recursive: true });
    cleanups.push(() => fs.rm(sibling, { recursive: true, force: true }));
    const outside = await tempDir('wtm-allow-outside-');
    const allowed = await loadAllowedRoots(root);

    await expect(resolveAllowedPath(root, allowed)).resolves.toBe(root);
    await expect(resolveAllowedPath(inside, allowed)).resolves.toBe(inside);
    await expect(resolveAllowedPath(path.join(inside, 'nested'), allowed)).resolves.toBe(
      path.join(inside, 'nested'),
    );
    expect(isPathInsideRoots(inside, allowed)).toBe(true);
    expect(isPathInsideRoots(sibling, allowed)).toBe(false);

    await expect(resolveAllowedPath(sibling, allowed)).rejects.toMatchObject({
      code: 'PATH_NOT_ALLOWED',
    });
    await expect(
      resolveAllowedPath(path.join(root, '..', path.basename(outside)), allowed),
    ).rejects.toMatchObject({ code: 'PATH_NOT_ALLOWED' });

    const link = path.join(root, 'escape-link');
    await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(resolveAllowedPath(link, allowed)).rejects.toMatchObject({
      code: 'PATH_NOT_ALLOWED',
    });

    await expect(resolveAllowedPath(path.join(root, 'missing'), allowed)).rejects.toMatchObject({
      code: 'INVALID_PATH',
    });
    await expect(
      resolveAllowedPath(path.join(outside, 'missing'), allowed),
    ).rejects.toMatchObject({ code: 'PATH_NOT_ALLOWED' });
  });
});
