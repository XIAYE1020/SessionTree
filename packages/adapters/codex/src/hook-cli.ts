import { processCodexHook } from './hook-runner.js';

async function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) raw += chunk;
  return processCodexHook(JSON.parse(raw));
}

// A damaged tree or an unsupported event must never block a Codex prompt.
main().then(
  (output) => process.stdout.write(JSON.stringify(output)),
  () => process.stdout.write('{}'),
);
