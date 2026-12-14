import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FILES, HELPER, MARKER, sha256 } from './patch-cli-yield-echo.mjs';

// cli-yield-echo: a claude-cli turn whose final text only repeats its sessions_yield status is NO_REPLY.
// V sent "Turn yielded." to Feishu group oc_78ba435b on 2026-12-14. See
// lab/release-files/cli-yield-echo/README.md.
const root = new URL('..', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, root), 'utf8');
const plan = JSON.parse(read('lab/cli-yield-echo.plan.json'));
const released = (name) => read(`lab/release-files/cli-yield-echo/${name}`);
const removedLines = (original, release) => {
  const releaseLines = new Set(release.split('\n'));
  return original.split('\n').filter((line) => !releaseLines.has(line)).map((line) => line.trim());
};
const isEcho = new Function(`${HELPER}\nreturn isSessionsYieldStatusEcho;`)();

test('plan pins V bytes before and the release files after', () => {
  assert.deepEqual(plan.files.map((f) => f.target), Object.keys(FILES).map((name) => `openclaw/dist/${name}`));
  for (const file of plan.files) {
    const name = file.target.replace('openclaw/dist/', '');
    const release = released(name);
    const original = FILES[name].unpatch(release);
    assert.equal(file.source, `lab/release-files/cli-yield-echo/${name}`);
    assert.equal(file.before, FILES[name].before);
    assert.equal(sha256(original), file.before, `${name} V bytes`);
    assert.equal(sha256(release), file.after, `${name} release bytes`);
    assert.equal(FILES[name].patch(original), release);
    assert.throws(() => FILES[name].patch(release), /already patched/);
  }
});

test('execute.runtime only keeps the private yield message and returns it with the evidence', () => {
  const name = 'execute.runtime-DRmvah87.js';
  const release = released(name);
  const original = FILES[name].unpatch(release);
  assert.deepEqual(removedLines(original, release), ['onYield: (_message, acknowledgment) => {']);
  assert.match(release, /onYield: \(message, acknowledgment\) => \{\n\t+yielded = true;\n\t+yieldMessage = message;\n\t+yieldAcknowledgment = acknowledgment;/);
  assert.match(release, /\.\.\.yielded && yieldMessage \? \{ yieldMessage \} : \{\},/);
  assert.equal(release.split('\n').length - original.split('\n').length, 4);
});

test('cli-runner turns only a yielded status echo into NO_REPLY', () => {
  const name = 'cli-runner-CQZaLUVE.js';
  const release = released(name);
  const original = FILES[name].unpatch(release);
  assert.deepEqual(removedLines(original, release), ['const text = output.text?.trim();']);
  assert.match(release, /const text = output\.yielded === true && isSessionsYieldStatusEcho\(finalText, output\.yieldMessage\) \? SILENT_REPLY_TOKEN : finalText;/);
  // the token it substitutes is the one the payload builder already uses for silent turns
  assert.match(release, /import \{ n as SILENT_REPLY_TOKEN \} from "\.\/tokens-DbeAFqg7\.js";/);
  assert.equal(release.split(`(${MARKER})`).length - 1, 1);
});

test('the echo check matches the status and the private message, not a reply', () => {
  for (const text of ['Turn yielded.', 'Turn yielded', 'turn yielded.', '**Turn yielded.**', '`Turn yielded.`', '「Turn yielded.」', '  Turn   yielded!  ']) {
    assert.equal(isEcho(text), true, text);
  }
  const message = '等 web_fetch 上限实测子会话返回 truncated/length。';
  assert.equal(isEcho(message, message), true);
  assert.equal(isEcho(` ${message} `, message), true);
  for (const text of [undefined, '', 'NO_REPLY', 'Turn yielded. The check is running; I will report back.', '我起了一个临时子会话，结果回来我再告诉你。']) {
    assert.equal(isEcho(text, message), false, String(text));
  }
  assert.equal(isEcho('...', '...'), false);
});
