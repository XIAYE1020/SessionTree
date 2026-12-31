import { readFileSync, statSync } from 'node:fs';

const manifest = path => JSON.parse(readFileSync(path, 'utf8'));
const { version } = manifest('package.json');
const plugins = 'dist/web/plugins';
try {
  for (const file of [
    'bin/session-tree.mjs', 'dist/cli.mjs', 'LICENSE', 'THIRD-PARTY-NOTICES.txt',
    ...['server.mjs', 'index.html', 'app.js', 'styles.css', 'shared.css', 'favicon.svg', 'icons.svg']
      .map(name => 'dist/web/' + name),
    plugins + '/.agents/plugins/marketplace.json', plugins + '/antigravity/sidecars/tree_panel/main.mjs',
    ...['antigravity', 'codex'].flatMap(host =>
      ['mcp-server.mjs', 'hook-cli.mjs'].map(name => `${plugins}/${host}/dist/${name}`)),
  ]) {
    const stat = statSync(file);
    if (!stat.isFile() || !stat.size) throw new Error('Empty or invalid file ' + file);
  }
  for (const file of ['antigravity/plugin.json', 'codex/.codex-plugin/plugin.json']) {
    if (manifest(plugins + '/' + file).version !== version) throw new Error('Version mismatch in ' + file);
  }
} catch (error) {
  console.error(error.message);
  console.error('Incomplete SessionTree package. Run pnpm run build at the repository root before packing.');
  process.exitCode = 1;
}
