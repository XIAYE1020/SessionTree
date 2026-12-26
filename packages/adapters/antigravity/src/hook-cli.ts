import { processAntigravityHook, type AntigravityHookInput } from './hook-runner.js';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function runHookCli(): Promise<void> {
  try {
    const raw = await readStdin();
    const parsed = (raw.trim() ? JSON.parse(raw) : {}) as AntigravityHookInput;
    const output = await processAntigravityHook(parsed);
    process.stdout.write(`${JSON.stringify(output)}\n`);
  } catch {
    // Always fail-open with valid empty protojson object so agent execution is never blocked
    process.stdout.write('{}\n');
  }
}

// Execute when run directly as CLI entrypoint
const isDirectMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  /hook-cli\.(mjs|js|ts)$/.test(process.argv[1]!);

if (isDirectMain) {
  void runHookCli();
}
