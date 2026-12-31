import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import release from '../../../package.json' with { type: 'json' };

const root = new URL('../../../', import.meta.url);

it('ships the same version across workspace packages and plugin manifests', async () => {
  for (const path of [
    'packages/core/package.json',
    'packages/ui/package.json',
    'packages/mcp-server/package.json',
    'packages/cli/package.json',
    'packages/adapters/antigravity/package.json',
    'packages/adapters/codex/package.json',
    'plugins/antigravity/plugin.json',
    'plugins/codex/.codex-plugin/plugin.json',
  ]) {
    const manifest = JSON.parse(await readFile(new URL(path, root), 'utf8'));
    expect(manifest.version, path).toBe(release.version);
  }
  const cliPkg = JSON.parse(await readFile(new URL('packages/cli/package.json', root), 'utf8'));
  expect(cliPkg.name).toBe('session-tree');
  expect(cliPkg.dependencies).toBeUndefined();
  expect(cliPkg.files).toEqual(expect.arrayContaining(['dist/cli.mjs', 'dist/web/', 'LICENSE', 'THIRD-PARTY-NOTICES.txt']));
  expect(cliPkg.scripts.prepack).toBeTruthy();
  expect(await readFile(new URL('packages/cli/bin/session-tree.mjs', root), 'utf8')).toMatch(/^#!\/usr\/bin\/env node\n/);
});

it('links the two READMEs and lists the same release downloads in both', async () => {
  const pages = ['README.md', 'README.en.md'];
  const downloads = ['SessionTree-Setup-x64.exe', 'SessionTree-Plugins.zip', 'SHA256SUMS.txt'];
  for (const [index, page] of pages.entries()) {
    const text = await readFile(new URL(page, root), 'utf8');
    expect(text.split('## ')[0]).toContain(`](./${pages[1 - index]})`);
    expect(text).toContain(`v${release.version}`);
    expect(text).not.toMatch(/升级前请先退出托盘|Quit the tray before an update/i);
    for (const file of downloads) {
      expect(text).toContain(`https://github.com/XIAYE1020/SessionTree/releases/latest/download/${file})`);
    }
  }
});

it('directs npx to the project release instead of the unrelated registry package', async () => {
  const url = `https://github.com/XIAYE1020/SessionTree/releases/download/v${release.version}/session-tree-${release.version}.tgz`;
  for (const page of ['README.md', 'README.en.md', 'packages/cli/README.md', 'scripts/release/README.txt']) {
    const text = await readFile(new URL(page, root), 'utf8');
    expect(text, page).toContain(`npx ${url}`);
    expect(text, page).not.toMatch(/\bnpx\s+session-tree\b/);
  }
});
