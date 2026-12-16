import { describe, expect, it } from 'vitest';
import { WorktreeManagerError } from '../../src/errors.js';
import { interpolateCommand, tokenizeCommand } from '../../src/processes/command-line.js';

describe('tokenizeCommand', () => {
  it('splits on whitespace and keeps quoted arguments intact', () => {
    expect(tokenizeCommand('npm run start -- --port 4200')).toEqual([
      'npm',
      'run',
      'start',
      '--',
      '--port',
      '4200',
    ]);
    expect(tokenizeCommand('node "my script.js" --name \'hello world\'')).toEqual([
      'node',
      'my script.js',
      '--name',
      'hello world',
    ]);
  });

  it('supports empty quoted arguments and escapes', () => {
    expect(tokenizeCommand('node "" \'\' a\\ b')).toEqual(['node', '', '', 'a b']);
    expect(tokenizeCommand('node "say \\"hi\\""')).toEqual(['node', 'say "hi"']);
  });

  it('keeps shell operators as literal arguments', () => {
    expect(tokenizeCommand('node server.js | tee out.log && echo done > file')).toEqual([
      'node',
      'server.js',
      '|',
      'tee',
      'out.log',
      '&&',
      'echo',
      'done',
      '>',
      'file',
    ]);
    expect(tokenizeCommand('echo $(whoami) `id`')).toEqual(['echo', '$(whoami)', '`id`']);
  });

  it('rejects unterminated quotes, trailing escape, and empty commands', () => {
    for (const command of ['node "unterminated', "node 'unterminated", 'node trailing\\', '   ', '']) {
      expect(() => tokenizeCommand(command)).toThrowError(WorktreeManagerError);
      try {
        tokenizeCommand(command);
      } catch (error) {
        expect((error as WorktreeManagerError).code).toBe('CONFIG_INVALID');
      }
    }
  });
});

describe('interpolateCommand', () => {
  const variables = {
    PORT: '4200',
    VITE_PORT: '4201',
    WORKTREE_PATH: '/code/app agent',
    WORKTREE_ID: 'wt_1234',
    WORKTREE_BRANCH: 'feature/auth',
    SERVICE_NAME: 'frontend',
  };

  it('replaces placeholders inside tokens without re-splitting', () => {
    const tokens = tokenizeCommand('npm run start -- --port ${PORT} --base ${WORKTREE_PATH}');
    expect(interpolateCommand(tokens, variables)).toEqual([
      'npm',
      'run',
      'start',
      '--',
      '--port',
      '4200',
      '--base',
      '/code/app agent',
    ]);
    expect(interpolateCommand(tokenizeCommand('vite --port=${VITE_PORT}'), variables)).toEqual([
      'vite',
      '--port=4201',
    ]);
  });

  it('leaves shell-style $PORT without braces for the child env', () => {
    expect(interpolateCommand(['sh', '-c', 'echo $PORT'], variables)).toEqual(['sh', '-c', 'echo $PORT']);
  });

  it('does not expand a substituted value again', () => {
    const result = interpolateCommand(['node', '${WORKTREE_PATH}'], {
      ...variables,
      WORKTREE_PATH: '${PORT}',
    });
    expect(result).toEqual(['node', '${PORT}']);
  });

  it('rejects unknown placeholders', () => {
    expect(() => interpolateCommand(['node', '${SECRET}'], variables)).toThrowError(/Unknown command placeholder/);
    expect(() => interpolateCommand(['node', '${}'], variables)).toThrowError(WorktreeManagerError);
  });

  it('rejects values with control characters', () => {
    expect(() =>
      interpolateCommand(['node', '${WORKTREE_BRANCH}'], { ...variables, WORKTREE_BRANCH: 'a\nb' }),
    ).toThrowError(/control characters/);
  });
});
