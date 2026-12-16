import { describe, expect, it } from 'vitest';
import {
  buildGeneratedEnvVariables,
  renderGeneratedEnvContent,
  servicePortVariableName,
} from '../../src/environment/env-files.js';

describe('buildGeneratedEnvVariables', () => {
  it('writes namespaced ports and suppresses a duplicated bare portVariable', () => {
    const variables = buildGeneratedEnvVariables({
      worktreeId: 'wt_abc',
      worktreePath: '/code/app-agent-a',
      branch: 'feature/auth',
      services: [
        { name: 'frontend', portVariable: 'PORT', port: 4201 },
        { name: 'backend', portVariable: 'PORT', port: 3001 },
      ],
    });
    expect(variables).toEqual([
      { name: 'BRANCHDOCK_WORKTREE_ID', value: 'wt_abc' },
      { name: 'BRANCHDOCK_WORKTREE_PATH', value: '/code/app-agent-a' },
      { name: 'BRANCHDOCK_BRANCH', value: 'feature/auth' },
      { name: 'BRANCHDOCK_FRONTEND_PORT', value: '4201' },
      { name: 'BRANCHDOCK_BACKEND_PORT', value: '3001' },
    ]);
  });

  it('writes the bare portVariable when it is unique among services', () => {
    const variables = buildGeneratedEnvVariables({
      worktreeId: 'wt_abc',
      worktreePath: '/code/app-agent-a',
      branch: null,
      services: [
        { name: 'frontend', portVariable: 'VITE_PORT', port: 4202 },
        { name: 'backend', portVariable: 'API_PORT', port: 3002 },
      ],
    });
    expect(variables).toContainEqual({ name: 'BRANCHDOCK_FRONTEND_PORT', value: '4202' });
    expect(variables).toContainEqual({ name: 'VITE_PORT', value: '4202' });
    expect(variables).toContainEqual({ name: 'BRANCHDOCK_BACKEND_PORT', value: '3002' });
    expect(variables).toContainEqual({ name: 'API_PORT', value: '3002' });
    expect(variables).toContainEqual({ name: 'BRANCHDOCK_BRANCH', value: '' });
  });

  it('writes one bare portVariable and namespaced entries for mixed duplicates', () => {
    const variables = buildGeneratedEnvVariables({
      worktreeId: 'wt_abc',
      worktreePath: '/code/app',
      branch: 'main',
      services: [
        { name: 'web', portVariable: 'PORT', port: 4000 },
        { name: 'api', portVariable: 'PORT', port: 4001 },
        { name: 'debug', portVariable: 'DEBUG_PORT', port: 9230 },
      ],
    });
    const names = variables.map((variable) => variable.name);
    expect(names).not.toContain('PORT');
    expect(names).toContain('DEBUG_PORT');
    expect(names).toContain('BRANCHDOCK_WEB_PORT');
    expect(names).toContain('BRANCHDOCK_API_PORT');
    expect(names).toContain('BRANCHDOCK_DEBUG_PORT');
  });

  it('skips services without ports and converts service names to upper snake case', () => {
    expect(servicePortVariableName('my-api')).toBe('BRANCHDOCK_MY_API_PORT');
    const variables = buildGeneratedEnvVariables({
      worktreeId: 'wt_abc',
      worktreePath: '/code/app',
      branch: 'main',
      services: [{ name: 'my-api', portVariable: 'PORT', port: null }],
    });
    expect(variables.map((variable) => variable.name)).toEqual([
      'BRANCHDOCK_WORKTREE_ID',
      'BRANCHDOCK_WORKTREE_PATH',
      'BRANCHDOCK_BRANCH',
    ]);
  });
});

describe('renderGeneratedEnvContent', () => {
  it('renders quoted dotenv lines with a timestamp and escapes special characters', () => {
    const content = renderGeneratedEnvContent(
      [
        { name: 'BRANCHDOCK_WORKTREE_PATH', value: 'C:\\code\\my "app"' },
        { name: 'BRANCHDOCK_BRANCH', value: 'line1\nline2' },
      ],
      '2026-12-16T10:00:00.000Z',
    );
    expect(content).toBe(
      [
        'BRANCHDOCK_WORKTREE_PATH="C:\\\\code\\\\my \\"app\\""',
        'BRANCHDOCK_BRANCH="line1\\nline2"',
        'BRANCHDOCK_GENERATED_AT="2026-12-16T10:00:00.000Z"',
        '',
      ].join('\n'),
    );
  });
});
