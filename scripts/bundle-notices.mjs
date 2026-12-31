import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// Use esbuild's output attribution so tree-shaken imports don't add unrelated licenses.
export async function writeBundleNotices(root, bundles, destination) {
  const packages = new Set();
  for (const { outputs } of bundles) {
    for (const { inputs } of Object.values(outputs)) {
      for (const [path, { bytesInOutput }] of Object.entries(inputs)) {
        const match = path.match(/^((?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+)\//);
        if (bytesInOutput && match) packages.add(match[1]);
      }
    }
  }
  if (!packages.size) throw new Error('Missing esbuild metadata for third-party notices.');
  const notices = new Map();
  for (const dir of packages) {
    const { name, version } = JSON.parse(await readFile(resolve(root, dir, 'package.json'), 'utf8'));
    const license = await readFile(resolve(root, dir, 'LICENSE'), 'utf8');
    if (!license.trim()) throw new Error(`Missing license text for ${name}`);
    notices.set(`${name} ${version}`, license.trimEnd());
  }
  const lines = [...notices.keys()].sort().map(key => key + '\n' + notices.get(key));
  await writeFile(destination, lines.join('\n\n') + '\n', 'utf8');
}
