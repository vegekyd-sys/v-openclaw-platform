// A workspace follows the release's payload without losing what the owner or the agent changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dedupeUnmanaged, globToRegex, managedPaths, mergeFile, mergeSections, updateWorkspace } from './workspace-update.mjs';

const B = (s) => (s == null ? null : Buffer.from(s));
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v-ws-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const put = (dir, files) => { for (const [p, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), c); } };
const policy = { system: ['skills/**', 'scripts/**', 'schedules.json'], sections: ['AGENTS.md'], owner: ['memory/**', 'USER.md', 'skills/mine/**'] };

test('globs: ** spans directories, * stays in one; owner beats system', () => {
  assert.ok(globToRegex('skills/**').test('skills/a/b/SKILL.md'));
  assert.ok(!globToRegex('scripts/*.py').test('scripts/x/y.py'));
  assert.deepEqual(managedPaths(policy, ['skills/a/SKILL.md', 'skills/mine/SKILL.md', 'memory/x.md', 'USER.md', 'AGENTS.md', 'notes.md']), ['AGENTS.md', 'skills/a/SKILL.md']);
});

test('three-way per file', () => {
  assert.deepEqual(mergeFile(B('a'), B('a'), B('b')), { action: 'update', content: B('b') });
  assert.deepEqual(mergeFile(B('a'), B('x'), B('b')), { action: 'conflict', content: B('b') });
  assert.deepEqual(mergeFile(B('a'), B('b'), B('b')), { action: 'unchanged' });
  assert.deepEqual(mergeFile(B('a'), null, B('b')), { action: 'kept-deleted' });
  assert.deepEqual(mergeFile(null, null, B('b')), { action: 'add', content: B('b') });
  assert.deepEqual(mergeFile(B('a'), B('a'), null), { action: 'delete' });
  assert.deepEqual(mergeFile(B('a'), B('x'), null), { action: 'kept-modified' });
  assert.deepEqual(mergeFile(null, B('x'), B('b')), { action: 'conflict', content: B('b') });
});

test('sections: system blocks follow the release, the owner\'s text around them stays', () => {
  const sec = (id, body) => `<!-- v-distro:begin ${id} -->\n${body}\n<!-- v-distro:end ${id} -->`;
  const base = `# Rules\n${sec('core', 'v1')}\n`;
  const cur = `# Rules\nmy own line\n${sec('core', 'v1')}\nanother of mine\n`;
  const next = `# Rules\n${sec('core', 'v2')}\n${sec('room', 'task rooms')}\n`;
  const r = mergeSections(B(base), B(cur), B(next));
  assert.equal(r.action, 'update');
  const text = r.content.toString();
  assert.match(text, /my own line/);
  assert.match(text, /another of mine/);
  assert.match(text, /v2/);
  assert.match(text, /task rooms/);
  assert.doesNotMatch(text, /v1/);
  // they edited the core section: kept, next goes to .new
  const edited = cur.replace('v1', 'v1 + mine');
  const c = mergeSections(B(base), B(edited), B(next));
  assert.equal(c.action, 'update-partial');
  assert.deepEqual(c.sections, ['core']);
  assert.match(c.content.toString(), /v1 \+ mine/);
  assert.match(c.content.toString(), /task rooms/);
  // no markers yet (seeded before sections existed): whole-file three-way
  assert.equal(mergeSections(B('# old'), B('# old'), B(next)).action, 'update');
  assert.equal(mergeSections(B('# old'), B('# old, edited'), B(next)).action, 'conflict');
});

test('workspace: system files move to the release, the owner\'s and edited ones do not', (t) => {
  const root = tmp(t);
  const [base, ws, next] = ['base', 'ws', 'next'].map((d) => path.join(root, d));
  put(base, { 'skills/a/SKILL.md': 'a1', 'skills/b/SKILL.md': 'b1', 'scripts/old.py': 'old', 'schedules.json': '[1]', 'USER.md': 'template' });
  put(ws, { 'skills/a/SKILL.md': 'a1', 'skills/b/SKILL.md': 'b1 edited by the agent', 'scripts/old.py': 'old', 'schedules.json': '[1]', 'USER.md': 'the owner, filled in', 'memory/2026-11-27.md': 'what happened', 'skills/mine/SKILL.md': 'owner skill' });
  put(next, { 'skills/a/SKILL.md': 'a2', 'skills/b/SKILL.md': 'b2', 'scripts/temp-preview.py': 'new script', 'schedules.json': '[1,2]', 'USER.md': 'template v2' });
  const r = updateWorkspace({ workspace: ws, baseDir: base, nextDir: next, policy });
  const read = (p) => fs.readFileSync(path.join(ws, p), 'utf8');
  assert.equal(read('skills/a/SKILL.md'), 'a2');
  assert.equal(read('skills/b/SKILL.md'), 'b1 edited by the agent');
  assert.equal(read('skills/b/SKILL.md.new'), 'b2');
  assert.equal(read('scripts/temp-preview.py'), 'new script');
  assert.ok(!fs.existsSync(path.join(ws, 'scripts/old.py')), 'dropped by the release and untouched here');
  assert.equal(read('schedules.json'), '[1,2]');
  assert.equal(read('USER.md'), 'the owner, filled in');
  assert.equal(read('memory/2026-11-27.md'), 'what happened');
  assert.equal(read('skills/mine/SKILL.md'), 'owner skill');
  assert.deepEqual(r.updated.sort(), ['schedules.json', 'skills/a/SKILL.md']);
  assert.deepEqual(r.added, ['scripts/temp-preview.py']);
  assert.deepEqual(r.deleted, ['scripts/old.py']);
  assert.deepEqual(r.conflicts, [{ path: 'skills/b/SKILL.md', newFile: 'skills/b/SKILL.md.new' }]);
  // rollback is the same move the other way: base = what we just applied, next = the old payload
  const back = updateWorkspace({ workspace: ws, baseDir: next, nextDir: base, policy });
  assert.equal(read('skills/a/SKILL.md'), 'a1');
  assert.equal(read('scripts/old.py'), 'old');
  assert.ok(!fs.existsSync(path.join(ws, 'scripts/temp-preview.py')));
  assert.equal(read('USER.md'), 'the owner, filled in');
  assert.ok(back.updated.includes('schedules.json'));
});

test('dry run writes nothing', (t) => {
  const root = tmp(t);
  const [base, ws, next] = ['base', 'ws', 'next'].map((d) => path.join(root, d));
  put(base, { 'skills/a/SKILL.md': 'a1' }); put(ws, { 'skills/a/SKILL.md': 'a1' }); put(next, { 'skills/a/SKILL.md': 'a2' });
  assert.deepEqual(updateWorkspace({ workspace: ws, baseDir: base, nextDir: next, policy, dryRun: true }).updated, ['skills/a/SKILL.md']);
  assert.equal(fs.readFileSync(path.join(ws, 'skills/a/SKILL.md'), 'utf8'), 'a1');
});

test('an unmanaged copy of a heading the release now manages is dropped, once', () => {
  const h = '## 重任务（视频剪辑、转码、批量渲染）——这台机器不扛';
  const sec = (body) => `<!-- v-distro:begin resources -->\n${body}\n<!-- v-distro:end resources -->`;
  const next = `# Rules\n${sec('## 资源与等待\n- 重任务不压垮这台机器\n' + h + '\npackaged')}\n`;
  const cur = `${next}\n${h}\nhand written\n\n## 主人和你后加的规则\nkeep me\n`;
  const d = dedupeUnmanaged(cur, next, [h]);
  assert.deepEqual(d.removed, [h]);
  assert.doesNotMatch(d.text, /hand written/);
  assert.match(d.text, /keep me/);
  assert.equal(d.text.split(h).length - 1, 1, 'the packaged copy stays');
  // The release does not carry the heading: the hand edit is not ours to touch.
  assert.deepEqual(dedupeUnmanaged(cur, `# Rules\n${sec('nothing')}\n`, [h]), { text: cur, removed: [] });
  // A heading inside the markers is managed text, never removed by this.
  assert.deepEqual(dedupeUnmanaged(next, next, [h]).removed, []);
  // The packaged rule may be a bullet, not the same heading: replacedBy names the sentence instead.
  const bullet = `# Rules\n${sec('## 资源与等待\n- 重任务不压垮这台机器\npackaged')}\n`;
  const d2 = dedupeUnmanaged(cur, bullet, [{ heading: h, replacedBy: '重任务不压垮这台机器' }]);
  assert.deepEqual(d2.removed, [h]);
  assert.doesNotMatch(d2.text, /hand written/);
  assert.deepEqual(dedupeUnmanaged(cur, bullet, [{ heading: h, replacedBy: '没进包的句子' }]).removed, []);
  // 小顾机器上 15:03 又把这节改成了另一个标题；两个都要认。
  const h2 = '## 重任务交给计算节点（与 V 的 Resource-Aware Execution 同款）';
  const cur2 = `${next}\n${h2}\nhand written\n`;
  assert.deepEqual(dedupeUnmanaged(cur2, next, [{ heading: h2, replacedBy: '重任务不压垮这台机器' }]).removed, [h2]);
});

test('workspace update reports the dedupe and leaves one copy', (t) => {
  const root = tmp(t);
  const [base, ws, next] = ['base', 'ws', 'next'].map((d) => path.join(root, d));
  const h = '## 重任务（视频剪辑、转码、批量渲染）——这台机器不扛';
  const sec = (body) => `<!-- v-distro:begin resources -->\n${body}\n<!-- v-distro:end resources -->`;
  put(base, { 'AGENTS.md': `# Rules\n${sec('old')}\n` });
  put(ws, { 'AGENTS.md': `# Rules\n${sec('old')}\n\n${h}\nmanual\n` });
  put(next, { 'AGENTS.md': `# Rules\n${sec('new\n- 重任务不压垮这台机器')}\n` });
  const p = { sections: ['AGENTS.md'], dedupe: { 'AGENTS.md': [{ heading: h, replacedBy: '重任务不压垮这台机器' }] } };
  const r = updateWorkspace({ workspace: ws, baseDir: base, nextDir: next, policy: p });
  const text = fs.readFileSync(path.join(ws, 'AGENTS.md'), 'utf8');
  assert.deepEqual(r.deduped, [{ path: 'AGENTS.md', removed: [h] }]);
  assert.doesNotMatch(text, /manual/);
  assert.equal(text.split(h).length - 1, 0, 'the hand-written heading is gone');
  assert.match(text, /重任务不压垮这台机器/, 'the packaged rule is there');
});
