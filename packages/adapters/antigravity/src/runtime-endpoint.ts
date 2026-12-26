import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { writeFileAtomic } from '@session-tree/core';

export interface AntigravityRuntimeEndpoint {
  lsAddress: string;
  csrfToken: string;
  updatedAt: string;
}

const ENDPOINT_CACHE_FILE = 'runtime-endpoint.json';

export function resolveDefaultPluginDataDir(explicitDir?: string): string {
  if (explicitDir && explicitDir.trim()) return explicitDir.trim();
  if (process.env.PLUGIN_DATA && process.env.PLUGIN_DATA.trim()) {
    return process.env.PLUGIN_DATA.trim();
  }
  const appData =
    process.env.ANTIGRAVITY_APP_DATA_DIR?.trim() ||
    join(homedir(), '.gemini', 'antigravity');
  return join(appData, 'plugin_data', 'session-tree');
}

export async function persistRuntimeEndpointFromEnv(
  pluginDataDir?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const lsAddress = env.ANTIGRAVITY_LS_ADDRESS?.trim();
  const csrfToken = env.ANTIGRAVITY_CSRF_TOKEN?.trim();
  if (!lsAddress || !csrfToken) return false;

  try {
    const dir = resolveDefaultPluginDataDir(pluginDataDir);
    await mkdir(dir, { recursive: true });
    const payload: AntigravityRuntimeEndpoint = {
      lsAddress,
      csrfToken,
      updatedAt: new Date().toISOString(),
    };
    await writeFileAtomic(join(dir, ENDPOINT_CACHE_FILE), `${JSON.stringify(payload, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

export interface ResolveEndpointOptions {
  lsAddress?: string;
  csrfToken?: string;
  pluginDataDir?: string;
  env?: NodeJS.ProcessEnv;
}

export function resolveAntigravityEndpoint(
  opts: ResolveEndpointOptions = {},
): { lsAddress: string; csrfToken: string; source: 'explicit' | 'env' | 'cache' } | null {
  if (opts.lsAddress?.trim() && opts.csrfToken?.trim()) {
    return {
      lsAddress: opts.lsAddress.trim(),
      csrfToken: opts.csrfToken.trim(),
      source: 'explicit',
    };
  }

  const env = opts.env ?? process.env;
  if (env.ANTIGRAVITY_LS_ADDRESS?.trim() && env.ANTIGRAVITY_CSRF_TOKEN?.trim()) {
    return {
      lsAddress: env.ANTIGRAVITY_LS_ADDRESS.trim(),
      csrfToken: env.ANTIGRAVITY_CSRF_TOKEN.trim(),
      source: 'env',
    };
  }

  try {
    const dir = resolveDefaultPluginDataDir(opts.pluginDataDir);
    const cachePath = join(dir, ENDPOINT_CACHE_FILE);
    if (existsSync(cachePath)) {
      const parsed = JSON.parse(readFileSync(cachePath, 'utf8')) as Partial<AntigravityRuntimeEndpoint>;
      if (parsed.lsAddress?.trim() && parsed.csrfToken?.trim()) {
        return {
          lsAddress: parsed.lsAddress.trim(),
          csrfToken: parsed.csrfToken.trim(),
          source: 'cache',
        };
      }
    }
  } catch {
    // ignore corrupt/unreadable cache
  }

  return null;
}
