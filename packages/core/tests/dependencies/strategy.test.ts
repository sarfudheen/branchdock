import { describe, expect, it } from 'vitest';
import { WorktreeManagerError } from '../../src/errors.js';
import {
  buildInstallCommand,
  selectDependencyStrategy,
  type StrategyInput,
} from '../../src/dependencies/strategy.js';
import type { DependencyFingerprint } from '../../src/dependencies/types.js';

function fingerprint(overrides: Partial<DependencyFingerprint> = {}): DependencyFingerprint {
  return {
    packageManager: 'npm',
    nodeMajor: 24,
    platform: 'linux',
    arch: 'x64',
    lockfile: 'package-lock.json',
    lockfileHash: 'lock-hash',
    manifestHash: 'manifest-hash',
    combined: 'combined-hash',
    ...overrides,
  };
}

function input(overrides: Partial<StrategyInput> = {}): StrategyInput {
  const target = fingerprint();
  return {
    requested: 'auto',
    targetFingerprint: target,
    reference: {
      path: '/code/main',
      fingerprint: fingerprint(),
      hasNodeModules: true,
      verified: true,
      isSameWorktree: false,
    },
    nativeAddonsDetected: false,
    hasLockfile: true,
    hasWorkspaceLayout: false,
    ...overrides,
  };
}

describe('selectDependencyStrategy (auto)', () => {
  it('uses symlink when fingerprints match, the reference is verified, and no native addons exist', () => {
    const choice = selectDependencyStrategy(input());
    expect(choice.decision.strategy).toBe('symlink');
    expect(choice.decision.rationale).toContain('symlink');
    expect(choice.warnings).toEqual([]);
    expect(choice.decision.signals).toMatchObject({
      referenceWorktreePath: '/code/main',
      referenceHasNodeModules: true,
      lockfileParity: true,
      platformMatches: true,
      nativeAddonsDetected: false,
      referenceVerified: true,
    });
  });

  it('uses install when there is no lockfile', () => {
    const choice = selectDependencyStrategy(input({ hasLockfile: false }));
    expect(choice.decision.strategy).toBe('install');
    expect(choice.decision.rationale).toContain('no lockfile');
  });

  it('uses cached-install when the reference has no node_modules', () => {
    const choice = selectDependencyStrategy(
      input({ reference: { ...input().reference, hasNodeModules: false } }),
    );
    expect(choice.decision.strategy).toBe('cached-install');
    expect(choice.decision.rationale).toContain('no node_modules');
  });

  it('uses cached-install when lockfile or manifest fingerprints differ', () => {
    const mismatch = selectDependencyStrategy(
      input({
        reference: {
          ...input().reference,
          fingerprint: fingerprint({ combined: 'other', lockfileHash: 'other' }),
        },
      }),
    );
    expect(mismatch.decision.strategy).toBe('cached-install');
    expect(mismatch.decision.signals.lockfileParity).toBe(false);
    expect(mismatch.decision.rationale).toContain('fingerprint differs');
  });

  it('uses cached-install when native addons are detected', () => {
    const choice = selectDependencyStrategy(input({ nativeAddonsDetected: true }));
    expect(choice.decision.strategy).toBe('cached-install');
    expect(choice.decision.rationale).toContain('native addons');
    expect(choice.decision.signals.nativeAddonsDetected).toBe(true);
  });

  it('uses cached-install when the reference is not verified in state', () => {
    const choice = selectDependencyStrategy(
      input({ reference: { ...input().reference, verified: false } }),
    );
    expect(choice.decision.strategy).toBe('cached-install');
    expect(choice.decision.rationale).toContain('not verified');
  });

  it('uses cached-install when target is its own reference', () => {
    const choice = selectDependencyStrategy(
      input({ reference: { ...input().reference, isSameWorktree: true, fingerprint: fingerprint() } }),
    );
    expect(choice.decision.strategy).toBe('cached-install');
    expect(choice.decision.rationale).toContain('reference worktree');
  });

  it('reports platform mismatch in signals', () => {
    const choice = selectDependencyStrategy(
      input({
        reference: {
          ...input().reference,
          verified: false,
          fingerprint: fingerprint({ platform: 'win32', combined: 'other' }),
        },
      }),
    );
    expect(choice.decision.signals.platformMatches).toBe(false);
    expect(choice.decision.strategy).toBe('cached-install');
  });
});

describe('selectDependencyStrategy (explicit)', () => {
  it('honours explicit install and cached-install', () => {
    expect(selectDependencyStrategy(input({ requested: 'install' })).decision.strategy).toBe('install');
    expect(selectDependencyStrategy(input({ requested: 'cached-install' })).decision.strategy).toBe(
      'cached-install',
    );
  });

  it('links with an explicit symlink even when the reference is unverified, with a warning', () => {
    const choice = selectDependencyStrategy(
      input({
        requested: 'symlink',
        reference: { ...input().reference, verified: false },
      }),
    );
    expect(choice.decision.strategy).toBe('symlink');
    expect(choice.warnings).toHaveLength(1);
    expect(choice.warnings[0]).toContain('not verified');
  });

  it.each([
    ['target is its own reference', { reference: { ...input().reference, isSameWorktree: true } }],
    ['no lockfile', { hasLockfile: false }],
    ['reference has no node_modules', { reference: { ...input().reference, hasNodeModules: false } }],
    [
      'fingerprint mismatch',
      { reference: { ...input().reference, fingerprint: fingerprint({ combined: 'other' }) } },
    ],
  ] as const)('rejects explicit symlink when %s', (_label, overrides) => {
    try {
      selectDependencyStrategy(input({ requested: 'symlink', ...overrides }));
      expect.unreachable('should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(WorktreeManagerError);
      expect((error as WorktreeManagerError).code).toBe('DEPENDENCY_CONFLICT');
    }
  });
});

describe('buildInstallCommand', () => {
  it('builds pnpm commands', () => {
    expect(buildInstallCommand({ packageManager: 'pnpm', yarnBerry: false, mode: 'cached-install', hasLockfile: true })).toEqual({
      command: 'pnpm',
      args: ['install', '--prefer-offline', '--frozen-lockfile'],
    });
    expect(buildInstallCommand({ packageManager: 'pnpm', yarnBerry: false, mode: 'install', hasLockfile: false })).toEqual({
      command: 'pnpm',
      args: ['install'],
    });
  });

  it('builds npm commands', () => {
    expect(buildInstallCommand({ packageManager: 'npm', yarnBerry: false, mode: 'cached-install', hasLockfile: true })).toEqual({
      command: 'npm',
      args: ['ci', '--prefer-offline', '--no-audit', '--no-fund'],
    });
    expect(buildInstallCommand({ packageManager: 'npm', yarnBerry: false, mode: 'install', hasLockfile: false })).toEqual({
      command: 'npm',
      args: ['install', '--no-audit', '--no-fund'],
    });
  });

  it('builds yarn classic and berry commands', () => {
    expect(
      buildInstallCommand({ packageManager: 'yarn', yarnBerry: false, mode: 'cached-install', hasLockfile: true }),
    ).toEqual({ command: 'yarn', args: ['install', '--prefer-offline', '--frozen-lockfile'] });
    expect(
      buildInstallCommand({ packageManager: 'yarn', yarnBerry: false, mode: 'install', hasLockfile: true }),
    ).toEqual({ command: 'yarn', args: ['install', '--frozen-lockfile'] });
    expect(
      buildInstallCommand({ packageManager: 'yarn', yarnBerry: true, mode: 'cached-install', hasLockfile: true }),
    ).toEqual({ command: 'yarn', args: ['install', '--immutable'] });
    expect(
      buildInstallCommand({ packageManager: 'yarn', yarnBerry: true, mode: 'install', hasLockfile: false }),
    ).toEqual({ command: 'yarn', args: ['install'] });
  });
});
