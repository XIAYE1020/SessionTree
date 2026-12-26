import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const pluginDir = resolve(rootDir, 'plugins', 'antigravity');
const distDir = resolve(pluginDir, 'dist');
const pluginSkillsDir = resolve(pluginDir, 'skills');

const esmBanner =
  "import { createRequire as __stCreateRequire } from 'node:module'; const require = __stCreateRequire(import.meta.url);";

async function main() {
  await rm(distDir, { recursive: true, force: true });
  await mkdir(distDir, { recursive: true });

  // 1. Bundle zero-dependency stdio MCP server
  await build({
    entryPoints: [resolve(rootDir, 'packages/mcp-server/src/index.ts')],
    outfile: resolve(distDir, 'mcp-server.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    sourcemap: false,
    banner: { js: esmBanner },
  });

  // 2. Bundle zero-dependency Antigravity hook CLI
  await build({
    entryPoints: [resolve(rootDir, 'packages/adapters/antigravity/src/hook-cli.ts')],
    outfile: resolve(distDir, 'hook-cli.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    sourcemap: false,
    banner: { js: esmBanner },
  });

  // 3. Bundle zero-dependency Sidecar UI backend (keeping built-in sidecar_sdk external)
  await build({
    entryPoints: [resolve(rootDir, 'packages/ui/src/sidecar-server.ts')],
    outfile: resolve(pluginDir, 'sidecars/tree_panel/main.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    sourcemap: false,
    external: ['sidecar_sdk'],
    banner: { js: esmBanner },
  });

  // 4. Sync skills into plugins/antigravity/skills/
  await rm(pluginSkillsDir, { recursive: true, force: true });
  await cp(resolve(rootDir, 'skills'), pluginSkillsDir, { recursive: true });

  console.log('✓ Built Antigravity plugin bundle at:', pluginDir);
}

main().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
