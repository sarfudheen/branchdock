import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/extension.ts'],
  outDir: 'dist',
  format: ['cjs'],
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  clean: true,
  silent: true,
  external: ['vscode'],
  // Bundle Core and its runtime dependencies so the extension ships as one file.
  noExternal: [/^(?!vscode$).+/],
});
