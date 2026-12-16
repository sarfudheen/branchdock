import { describe, expect, it } from 'vitest';
import {
  checkProcessOwnership,
  commandSignature,
  type ProcessInspector,
} from '../../src/processes/ownership.js';

function fakeInspector(alive: boolean, token: string | null): ProcessInspector {
  return {
    isAlive: () => alive,
    getStartToken: async () => token,
  };
}

describe('checkProcessOwnership', () => {
  const record = { pid: 1234, startToken: 'boot:999' };

  it('returns owned when the PID is alive with the same start token', async () => {
    await expect(checkProcessOwnership(record, fakeInspector(true, 'boot:999'))).resolves.toBe('owned');
  });

  it('returns dead when the PID is not alive', async () => {
    await expect(checkProcessOwnership(record, fakeInspector(false, null))).resolves.toBe('dead');
  });

  it('returns mismatch for a reused PID with another start token', async () => {
    await expect(checkProcessOwnership(record, fakeInspector(true, 'boot:1000'))).resolves.toBe('mismatch');
  });

  it('returns mismatch when the token cannot be read for a live PID', async () => {
    await expect(checkProcessOwnership(record, fakeInspector(true, null))).resolves.toBe('mismatch');
  });

  it('returns dead when the token disappears and the PID is gone', async () => {
    let alive = true;
    const inspector: ProcessInspector = {
      isAlive: () => alive,
      getStartToken: async () => {
        alive = false;
        return null;
      },
    };
    await expect(checkProcessOwnership(record, inspector)).resolves.toBe('dead');
  });
});

describe('commandSignature', () => {
  it('is stable and changes with argv or cwd', () => {
    const a = commandSignature(['node', 'server.js', '--port', '4200'], '/code/app');
    const b = commandSignature(['node', 'server.js', '--port', '4200'], '/code/app');
    const c = commandSignature(['node', 'server.js', '--port', '4201'], '/code/app');
    const d = commandSignature(['node', 'server.js', '--port', '4200'], '/code/other');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toBe(d);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
  });
});
