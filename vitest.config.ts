import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@session-tree/core': resolve(__dirname, 'packages/core/src/index.ts'),
      '@session-tree/adapter-codex/desktop': resolve(__dirname, 'packages/adapters/codex/src/desktop.ts'),
      '@session-tree/adapter-codex/cli': resolve(__dirname, 'packages/adapters/codex/src/cli.ts'),
      '@session-tree/adapter-codex': resolve(__dirname, 'packages/adapters/codex/src/index.ts'),
      '@session-tree/adapter-antigravity': resolve(
        __dirname,
        'packages/adapters/antigravity/src/index.ts',
      ),
      '@session-tree/mcp-server': resolve(__dirname, 'packages/mcp-server/src/index.ts'),
      '@session-tree/ui': resolve(__dirname, 'packages/ui/src/index.ts'),
    },
  },
  test: {
    include: ['packages/**/*.test.ts'],
    environment: 'node',
  },
});
