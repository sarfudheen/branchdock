import { describe, expect, it } from 'vitest';
import { parseWorktreePorcelain, shortBranchName } from '../../src/worktree/git.js';

describe('parseWorktreePorcelain', () => {
  it('parses main and linked worktrees with branches', () => {
    const output = [
      'worktree /code/app',
      'HEAD 1111111111111111111111111111111111111111',
      'branch refs/heads/main',
      '',
      'worktree /code/app-agent-a',
      'HEAD 2222222222222222222222222222222222222222',
      'branch refs/heads/feature/auth',
      '',
      '',
    ].join('\n');

    expect(parseWorktreePorcelain(output)).toEqual([
      {
        path: '/code/app',
        head: '1111111111111111111111111111111111111111',
        branchRef: 'refs/heads/main',
        bare: false,
        detached: false,
        locked: false,
        prunable: false,
      },
      {
        path: '/code/app-agent-a',
        head: '2222222222222222222222222222222222222222',
        branchRef: 'refs/heads/feature/auth',
        bare: false,
        detached: false,
        locked: false,
        prunable: false,
      },
    ]);
  });

  it('parses detached, locked, prunable, and bare attributes', () => {
    const output = [
      'worktree /code/app',
      'HEAD abcdef',
      'detached',
      'locked reason with spaces',
      '',
      'worktree /code/app-gone',
      'HEAD 123456',
      'branch refs/heads/old',
      'prunable gitdir file points to non-existent location',
      '',
      'worktree /code/bare.git',
      'bare',
      'unknown-future-attribute value',
      '',
    ].join('\n');

    const parsed = parseWorktreePorcelain(output);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toMatchObject({ detached: true, locked: true, branchRef: null });
    expect(parsed[1]).toMatchObject({ prunable: true, branchRef: 'refs/heads/old' });
    expect(parsed[2]).toMatchObject({ bare: true, head: null, branchRef: null });
  });

  it('handles CRLF, paths with spaces, and missing final newline', () => {
    const output = 'worktree C:\\code\\my app\r\nHEAD 999\r\nbranch refs/heads/main\r\n';
    expect(parseWorktreePorcelain(output)).toEqual([
      {
        path: 'C:\\code\\my app',
        head: '999',
        branchRef: 'refs/heads/main',
        bare: false,
        detached: false,
        locked: false,
        prunable: false,
      },
    ]);
  });

  it('returns an empty list for empty output', () => {
    expect(parseWorktreePorcelain('')).toEqual([]);
    expect(parseWorktreePorcelain('\n\n')).toEqual([]);
  });

  it('strips refs/heads from branch names', () => {
    expect(shortBranchName('refs/heads/feature/x')).toBe('feature/x');
    expect(shortBranchName('refs/tags/v1')).toBe('refs/tags/v1');
    expect(shortBranchName(null)).toBeNull();
  });
});
