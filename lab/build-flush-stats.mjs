import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const before = 'a7a2a568a8136ef40812e7de0459955ecada364d3541bcabeef81a8862b4014b';
export const input = new URL('./release-files/session-budget-maintenance/agent-runner-memory-7VF-zwNt.js', import.meta.url);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function patch(source) {
  if (sha(source) !== before) throw new Error('Unexpected memory runner bytes');
  const anchor = 'const shouldCheckTranscriptSizeForForcedFlush = Boolean(entry && ';
  if (source.split(anchor).length !== 2) throw new Error('Expected exactly one size gate');
  // A usage refresh can replace the entry. Keep the original scan on that path.
  return source.replace(anchor, anchor + '(shouldReadTranscript || !hasAlreadyFlushedForCurrentCompaction(entry)) && ');
}

// Build a separate staging input. Never rewrite the pinned baseline.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const output = process.argv[2];
  if (!output) throw new Error('usage: node lab/build-flush-stats.mjs <new-output-file>');
  const bytes = patch(readFileSync(input, 'utf8'));
  writeFileSync(output, bytes, { flag: 'wx' });
  console.log(JSON.stringify({ before, after: sha(bytes), target: 'openclaw/dist/agent-runner-memory-7VF-zwNt.js' }));
}
