import { build } from 'esbuild';
import { cp, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureCodexMcp } from './codex-mcp-config.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const pluginDir = resolve(rootDir, 'plugins', 'antigravity');
const distDir = resolve(pluginDir, 'dist');
const pluginSkillsDir = resolve(pluginDir, 'skills');

const esmBanner =
  "import { createRequire as __stCreateRequire } from 'node:module'; const require = __stCreateRequire(import.meta.url);";

async function main() {
  const codexDist = resolve(rootDir, 'plugins/codex/dist');
  for (const [host, mcp, outdir] of [
    ['antigravity', 'index', distDir],
    ['codex', 'codex', codexDist],
  ]) {
    await rm(outdir, { recursive: true, force: true });
    await build({
      entryPoints: {
        'mcp-server': resolve(rootDir, `packages/mcp-server/src/${mcp}.ts`),
        'hook-cli': resolve(rootDir, `packages/adapters/${host}/src/hook-cli.ts`),
      },
      outdir,
      outExtension: { '.js': '.mjs' },
      bundle: true,
      platform: 'node',
      target: 'node20',
      format: 'esm',
      banner: { js: esmBanner },
    });
  }

  // Bundle the Sidecar UI backend (keeping built-in sidecar_sdk external)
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

  // Codex has its own skills with different commands and navigation.
  await rm(pluginSkillsDir, { recursive: true, force: true });
  await cp(resolve(rootDir, 'skills'), pluginSkillsDir, { recursive: true });
  configureCodexMcp(dirname(codexDist), dirname(codexDist));

  const web = resolve(rootDir, 'dist/web');
  await build({
    entryPoints: [resolve(rootDir, 'packages/mcp-server/src/web/main.ts')],
    outfile: resolve(web, 'server.mjs'), platform: 'node', format: 'esm',
    target: 'node20', bundle: true, banner: { js: esmBanner },
  });
  await cp(resolve(rootDir, 'packages/ui/web'), web, { recursive: true });
  console.log('✓ Built SessionTree web at:', web);

  console.log('✓ Built Antigravity plugin bundle at:', pluginDir);
  console.log('✓ Built Codex plugin bundle at:', dirname(codexDist));
}

main().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
