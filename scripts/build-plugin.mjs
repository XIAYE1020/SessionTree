import { build as bundle } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureCodexMcp } from './codex-mcp-config.mjs';
import { writeBundleNotices } from './bundle-notices.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const pluginDir = resolve(rootDir, 'plugins', 'antigravity');
const distDir = resolve(pluginDir, 'dist');
const pluginSkillsDir = resolve(pluginDir, 'skills');
const webSource = resolve(rootDir, 'packages/ui/web');

const esmBanner =
  "import { createRequire as __stCreateRequire } from 'node:module'; const require = __stCreateRequire(import.meta.url);";

async function main() {
  const { version } = JSON.parse(await readFile(resolve(rootDir, 'package.json'), 'utf8'));
  const bundles = [];
  async function build(options) {
    const result = await bundle({ ...options, absWorkingDir: rootDir, metafile: true });
    bundles.push(result.metafile);
  }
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

  // Both plugins ship independently. Source their artwork from the web UI.
  for (const dir of [pluginDir, dirname(codexDist)]) {
    await cp(resolve(webSource, 'favicon.svg'), resolve(dir, 'assets/logo.svg'));
  }
  const panel = resolve(pluginDir, 'sidecars/tree_panel');
  // Both hosts run the same tree UI. The Sidecar adds its SDK bridge and a compact layout.
  for (const [source, target] of [
    ['shared.css', 'shared.css'], ['icons.svg', 'icons.svg'], ['app.js', 'tree.js'], ['styles.css', 'tree.css'],
  ]) {
    await cp(resolve(webSource, source), resolve(panel, target));
  }
  const webHtml = await readFile(resolve(webSource, 'index.html'), 'utf8');
  const body = webHtml.match(/<body>([\s\S]*?)<\/body>/)?.[1];
  if (!body) throw new Error('Missing SessionTree UI body');
  await writeFile(resolve(panel, 'tree.html'), body);

  // Bundle the Sidecar UI backend (keeping built-in sidecar_sdk external)
  await build({
    entryPoints: [resolve(rootDir, 'packages/ui/src/sidecar-server.ts')],
    outfile: resolve(panel, 'main.mjs'),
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
  // The packaged installer must find Store and npm installations just like the web app.
  await bundle({
    entryPoints: [resolve(rootDir, 'packages/adapters/codex/src/cli.ts')],
    outfile: resolve(rootDir, 'dist/windows-codex-cli.mjs'),
    platform: 'node', format: 'esm', target: 'node20', bundle: true,
  });

  const web = resolve(rootDir, 'dist/web');
  await rm(web, { recursive: true, force: true });
  await build({
    entryPoints: [resolve(rootDir, 'packages/mcp-server/src/web/main.ts')],
    outfile: resolve(web, 'server.mjs'), platform: 'node', format: 'esm',
    target: 'node20', bundle: true, banner: { js: esmBanner },
  });
  await cp(webSource, web, { recursive: true });
  // Bundle clean plugin templates alongside the web app so one-click web setup works standalone.
  const webPlugins = resolve(web, 'plugins');
  await cp(resolve(rootDir, 'plugins/.agents'), resolve(webPlugins, '.agents'), { recursive: true });
  await cp(pluginDir, resolve(webPlugins, 'antigravity'), { recursive: true });
  await cp(dirname(codexDist), resolve(webPlugins, 'codex'), { recursive: true });
  await rm(resolve(webPlugins, 'codex/.mcp.json'), { force: true });

  // Bundle agent-doctor helper for the Windows installer / tray setup script.
  await bundle({
    entryPoints: [resolve(rootDir, 'packages/mcp-server/src/web/agent-doctor.ts')],
    outfile: resolve(rootDir, 'dist/agent-doctor.mjs'),
    platform: 'node',
    format: 'esm',
    target: 'node20',
    bundle: true,
    banner: { js: esmBanner },
  });

  // Stage cross-platform npx CLI package (zero runtime dependencies, no Windows .exe).
  const cliRoot = resolve(rootDir, 'packages/cli');
  const cliDist = resolve(cliRoot, 'dist');
  await rm(cliDist, { recursive: true, force: true });
  await build({
    entryPoints: [resolve(rootDir, 'packages/mcp-server/src/web/cli.ts')],
    outfile: resolve(cliDist, 'cli.mjs'),
    platform: 'node',
    format: 'esm',
    target: 'node20',
    bundle: true,
    banner: { js: esmBanner },
  });
  await cp(web, resolve(cliDist, 'web'), { recursive: true });
  await cp(resolve(rootDir, 'LICENSE'), resolve(cliRoot, 'LICENSE'), { force: true });
  await writeBundleNotices(rootDir, bundles, resolve(cliRoot, 'THIRD-PARTY-NOTICES.txt'));
  console.log(`✓ Built cross-platform CLI package at:`, cliRoot);
  console.log(`✓ Built SessionTree v${version} web at:`, web);
  if (process.platform === 'win32') {
    const compiler = resolve(process.env.SystemRoot, 'Microsoft.NET/Framework/v4.0.30319/csc.exe');
    // Windows uses four numeric components for file versions. Keep the
    // package version, including any pre-release suffix, for ProductVersion.
    const assemblyInfo = resolve(rootDir, 'dist/SessionTree.AssemblyInfo.cs');
    const fileVersion = version.split(/[-+]/)[0] + '.0';
    await writeFile(assemblyInfo, `using System.Reflection;
[assembly: AssemblyTitle("SessionTree")]
[assembly: AssemblyProduct("SessionTree")]
[assembly: AssemblyVersion("${fileVersion}")]
[assembly: AssemblyFileVersion("${fileVersion}")]
[assembly: AssemblyInformationalVersion("${version}")]
`);
    execFileSync(compiler, [
      '/nologo', '/target:winexe', '/optimize+', '/codepage:65001',
      '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', '/reference:Microsoft.CSharp.dll',
      '/win32icon:' + resolve(__dirname, 'windows/session-tree.ico'),
      '/out:' + resolve(web, 'SessionTree.exe'),
      assemblyInfo,
      ...['SessionTree.cs', 'StartupShortcut.cs', 'TrayMenu.cs'].map(name => resolve(__dirname, 'windows', name)),
    ], { windowsHide: true, stdio: 'inherit' });
    await writeFile(resolve(web, 'node.path'), process.execPath);
    console.log('✓ Built Windows tray at:', resolve(web, 'SessionTree.exe'));
  }

  console.log('✓ Built Antigravity plugin bundle at:', pluginDir);
  console.log('✓ Built Codex plugin bundle at:', dirname(codexDist));
}

main().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
