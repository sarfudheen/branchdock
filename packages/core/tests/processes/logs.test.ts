import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LogFollower, prepareLogFile, readLogTail } from '../../src/processes/logs.js';

let tempDir: string;

beforeEach(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wtm-logs-'));
});

afterEach(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

describe('readLogTail', () => {
  it('returns empty text for a missing file', async () => {
    await expect(readLogTail(path.join(tempDir, 'missing.log'))).resolves.toBe('');
  });

  it('returns the last N lines', async () => {
    const file = path.join(tempDir, 'service.log');
    await fs.writeFile(file, 'one\ntwo\nthree\nfour\n', 'utf8');
    await expect(readLogTail(file, { tail: 2 })).resolves.toBe('three\nfour');
    await expect(readLogTail(file, { tail: 0 })).resolves.toBe('');
    await expect(readLogTail(file, { tail: 100 })).resolves.toBe('one\ntwo\nthree\nfour');
  });

  it('respects maxBytes and drops a partial first line', async () => {
    const file = path.join(tempDir, 'service.log');
    await fs.writeFile(file, 'aaaa\nbbbb\ncccc\ndddd\n', 'utf8');
    // Last 13 bytes start in the middle of "bbbb\n".
    await expect(readLogTail(file, { tail: 10, maxBytes: 13 })).resolves.toBe('cccc\ndddd');
    // A read that starts exactly at a line boundary keeps that line.
    await expect(readLogTail(file, { tail: 10, maxBytes: 10 })).resolves.toBe('cccc\ndddd');
  });

  it('handles CRLF output', async () => {
    const file = path.join(tempDir, 'crlf.log');
    await fs.writeFile(file, 'first\r\nsecond\r\n', 'utf8');
    await expect(readLogTail(file, { tail: 2 })).resolves.toBe('first\nsecond');
  });
});

describe('LogFollower', () => {
  it('reads only bytes appended after the offset', async () => {
    const file = path.join(tempDir, 'follow.log');
    await fs.writeFile(file, 'old line\n', 'utf8');
    const follower = new LogFollower(file);
    await follower.seekToEnd();
    await expect(follower.readNewText()).resolves.toBe('');

    await fs.appendFile(file, 'new line\n', 'utf8');
    await expect(follower.readNewText()).resolves.toBe('new line\n');
    await expect(follower.readNewText()).resolves.toBe('');

    await fs.appendFile(file, 'more\n', 'utf8');
    await expect(follower.readNewText()).resolves.toBe('more\n');
  });

  it('restarts from zero when the file shrinks (rotation)', async () => {
    const file = path.join(tempDir, 'rotated.log');
    await fs.writeFile(file, 'long content here\n', 'utf8');
    const follower = new LogFollower(file);
    await follower.seekToEnd();
    await fs.writeFile(file, 'short\n', 'utf8');
    await expect(follower.readNewText()).resolves.toBe('short\n');
  });
});

describe('prepareLogFile', () => {
  it('rotates a log at 10 MiB and keeps one previous generation', async () => {
    const file = path.join(tempDir, 'big.log');
    await fs.writeFile(file, 'old rotated\n', 'utf8');
    await fs.writeFile(`${file}.1`, 'older\n', 'utf8');
    const handle = await fs.open(file, 'r+');
    await handle.truncate(10 * 1024 * 1024);
    await handle.close();

    await prepareLogFile(file);

    const rotated = await fs.readFile(`${file}.1`);
    expect(rotated.subarray(0, 'old rotated\n'.length).toString('utf8')).toBe('old rotated\n');
    expect(rotated.length).toBe(10 * 1024 * 1024);
    await expect(fs.access(file)).rejects.toThrow();
  });

  it('leaves small logs in place', async () => {
    const file = path.join(tempDir, 'small.log');
    await fs.writeFile(file, 'keep me\n', 'utf8');
    await prepareLogFile(file);
    await expect(fs.readFile(file, 'utf8')).resolves.toBe('keep me\n');
    await expect(fs.access(`${file}.1`)).rejects.toThrow();
  });
});
