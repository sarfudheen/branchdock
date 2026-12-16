import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  formatConfigError,
  worktreeManagerConfigSchema,
} from '../../src/index.js';

const examplePath = fileURLToPath(new URL('../../../../examples/worktree-manager.json', import.meta.url));

describe('worktreeManagerConfigSchema', () => {
  it('applies documented defaults for an empty config', () => {
    expect(DEFAULT_CONFIG.packageManager).toBe('auto');
    expect(DEFAULT_CONFIG.dependencyStrategy).toBe('auto');
    expect(DEFAULT_CONFIG.maxConcurrentServices).toBe(12);
    expect(DEFAULT_CONFIG.services).toEqual([]);
    expect(DEFAULT_CONFIG.environment).toEqual({
      copy: ['.env', '.env.local', '.env.development', '.env.development.local'],
      exclude: ['.env.production', '.env.*.production'],
      overwrite: false,
      generatedEnvFile: '.env.worktree.local',
    });
    expect(DEFAULT_CONFIG.ports.strategy).toBe('incremental');
    expect(DEFAULT_CONFIG.ports.ranges).toEqual({
      frontend: [4200, 4299],
      backend: [3000, 3099],
      debug: [9229, 9329],
      default: [4000, 4099],
    });
  });

  it('parses the example configuration', () => {
    const example: unknown = JSON.parse(readFileSync(examplePath, 'utf8'));
    const parsed = worktreeManagerConfigSchema.parse(example);
    expect(parsed.services.map((service) => service.name)).toEqual(['frontend', 'backend']);
    expect(parsed.services[0]?.dependsOn).toEqual(['backend']);
    expect(parsed.services[0]?.directory).toBe('frontend');
    expect(parsed.services[1]?.healthCheck).toMatchObject({ type: 'http', path: '/health', timeoutMs: 20000 });
  });

  it('fills nested defaults for partial input', () => {
    const parsed = worktreeManagerConfigSchema.parse({
      ports: { ranges: { web: [4100, 4150] } },
      services: [{ name: 'web', command: 'node server.js' }],
    });
    expect(parsed.ports.strategy).toBe('incremental');
    expect(parsed.ports.ranges.web).toEqual([4100, 4150]);
    expect(parsed.environment.overwrite).toBe(false);
    expect(parsed.services[0]).toMatchObject({
      directory: '.',
      portVariable: 'PORT',
      dependsOn: [],
    });
    expect(parsed.services[0]?.portRange).toBeUndefined();
  });

  it('accepts service env, portRange, and all health check types', () => {
    const parsed = worktreeManagerConfigSchema.parse({
      ports: { ranges: { api: [5000, 5010], debug: [9300, 9310] } },
      services: [
        {
          name: 'api',
          command: 'node api.js',
          portRange: 'api',
          portVariable: 'API_PORT',
          env: { NODE_ENV: 'development' },
          healthCheck: { type: 'tcp' },
        },
        {
          name: 'worker',
          command: 'node worker.js',
          portVariable: 'DEBUG_PORT',
          portRange: 'debug',
          healthCheck: { type: 'stdout', pattern: '^ready$' },
        },
        {
          name: 'web',
          command: 'node web.js',
          healthCheck: { type: 'http', path: '/healthz' },
        },
      ],
    });
    expect(parsed.services[0]?.portRange).toBe('api');
    expect(parsed.services[1]?.healthCheck).toEqual({ type: 'stdout', pattern: '^ready$', timeoutMs: 30000 });
    expect(parsed.services[2]?.healthCheck).toMatchObject({ type: 'http', path: '/healthz', intervalMs: 500 });
  });

  it.each([
    ['unknown top-level key', { servicez: [] }],
    ['unknown nested key', { environment: { copy: ['.env'], typo: true } }],
    ['duplicate service names', { services: [{ name: 'a', command: 'x' }, { name: 'a', command: 'y' }] }],
    ['self dependency', { services: [{ name: 'a', command: 'x', dependsOn: ['a'] }] }],
    [
      'dependency cycle',
      {
        services: [
          { name: 'a', command: 'x', dependsOn: ['b'] },
          { name: 'b', command: 'x', dependsOn: ['a'] },
        ],
      },
    ],
    ['unknown dependency', { services: [{ name: 'a', command: 'x', dependsOn: ['ghost'] }] }],
    ['unknown portRange', { services: [{ name: 'a', command: 'x', portRange: 'nope' }] }],
    ['port range start greater than end', { ports: { ranges: { web: [5000, 4000] } } }],
    ['port below 1024', { ports: { ranges: { web: [80, 90] } } }],
    ['port above 65535', { ports: { ranges: { web: [65530, 65536] } } }],
    ['directory traversal', { services: [{ name: 'a', command: 'x', directory: '../outside' }] }],
    ['absolute service directory', { services: [{ name: 'a', command: 'x', directory: '/etc' }] }],
    ['windows drive path', { services: [{ name: 'a', command: 'x', directory: 'C:\\outside' }] }],
    ['absolute env copy path', { environment: { copy: ['/etc/passwd'] } }],
    ['env copy traversal', { environment: { copy: ['../.env'] } }],
    ['generated file also copied', { environment: { copy: ['.env.worktree.local'] } }],
    ['invalid stdout regex', { services: [{ name: 'a', command: 'x', healthCheck: { type: 'stdout', pattern: '(' } }] }],
    ['http health path without slash', { services: [{ name: 'a', command: 'x', healthCheck: { type: 'http', path: 'health' } }] }],
    ['empty command', { services: [{ name: 'a', command: '   ' }] }],
    ['invalid service name', { services: [{ name: '-bad', command: 'x' }] }],
    ['invalid port variable', { services: [{ name: 'a', command: 'x', portVariable: '1PORT' }] }],
    ['maxConcurrentServices zero', { maxConcurrentServices: 0 }],
    ['unsupported package manager', { packageManager: 'bun' }],
  ])('rejects %s', (_label, input) => {
    const result = worktreeManagerConfigSchema.safeParse(input);
    expect(result.success).toBe(false);
  });

  it('formats errors with field paths', () => {
    const result = worktreeManagerConfigSchema.safeParse({
      services: [{ name: 'a', command: 'x', portRange: 'nope' }],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const formatted = formatConfigError(result.error);
      expect(formatted).toContain('Invalid .worktree-manager.json:');
      expect(formatted).toContain('services.0.portRange');
      expect(formatted).toContain('Unknown port range "nope"');
    }
  });
});
