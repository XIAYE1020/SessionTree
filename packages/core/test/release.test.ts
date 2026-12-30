import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import release from '../../../package.json' with { type: 'json' };

const root = new URL('../../../', import.meta.url);

it('ships the same version across workspace packages and plugin manifests', async () => {
  for (const path of [
    'packages/core/package.json',
    'packages/ui/package.json',
    'packages/mcp-server/package.json',
    'packages/adapters/antigravity/package.json',
    'packages/adapters/codex/package.json',
    'plugins/antigravity/plugin.json',
    'plugins/codex/.codex-plugin/plugin.json',
  ]) {
    const manifest = JSON.parse(await readFile(new URL(path, root), 'utf8'));
    expect(manifest.version, path).toBe(release.version);
  }
});

it('links the two READMEs and lists the same release downloads in both', async () => {
  const pages = ['README.md', 'README.en.md'];
  const downloads = ['SessionTree-Setup-x64.exe', 'SessionTree-Plugins.zip', 'SHA256SUMS.txt'];
  for (const [index, page] of pages.entries()) {
    const text = await readFile(new URL(page, root), 'utf8');
    expect(text.split('## ')[0]).toContain(`](./${pages[1 - index]})`);
    expect(text).toContain(`v${release.version}`);
    for (const file of downloads) {
      expect(text).toContain(`https://github.com/XIAYE1020/SessionTree/releases/latest/download/${file})`);
    }
  }
});
