// Rebuild the db91 overlay from the matching openclaw-versa source:
// node lab/build-grok-weekly-usage.mjs <clean-db91-dist> <openclaw-versa-checkout>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , dist, checkout] = process.argv;
assert(dist && checkout, 'Expected the db91 dist and openclaw-versa checkout directories');
const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(readFileSync(join(repo, 'lab/grok-weekly-usage.plan.json'), 'utf8'));
const [file] = plan.files;
const sha = (s) => createHash('sha256').update(s).digest('hex');
const original = readFileSync(join(dist, basename(file.target)), 'utf8');
assert.equal(sha(original), file.before, 'db91 Grok billing module drifted');
const source = readFileSync(join(checkout, 'extensions/xai/usage.ts'), 'utf8');
const start = source.indexOf('function isUnusedUnifiedWeek(');
const end = source.indexOf('function resolveBilling(');
assert(start !== -1 && end > start && source.slice(start, end).includes('function resolveUsageWindow('));
const windowFunctions = stripTypeScriptTypes(source.slice(start, end), { mode: 'transform' });
const patched = original.replace(/function parseCurrentPeriod\([\s\S]+?(?=function resolveBilling\()/, () => windowFunctions);
assert.notEqual(patched, original);
const output = join(repo, file.source);
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, patched);
console.log(JSON.stringify({ ...file, after: sha(patched) }));
