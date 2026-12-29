// Only a private VLab snapshot. No Gateway, external provider or task launch.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
const { OPENCLAW_STATE_DIR: state, VLAB_CANDIDATE_RUNTIME: runtime, VLAB_SHARED_STATE_DIR: shared } = process.env;
assert(runtime && state && shared);
const relative = 'plugins/workboard/workboard.sqlite';
const file = realpathSync(join(state, relative));
assert.notEqual(file, realpathSync(join(shared, relative)));
const { t: open } = await import(join(runtime, 'openclaw/dist/sqlite-store-CH-caj1l.js'));
const db = new DatabaseSync(file);
const copy = file + '.before';
await backup(db, copy);
const apply = action => console.log(execFileSync('python3',
  ['-B', resolve('lab/workboard-owner-index/migrate.py'), action, file, copy], { encoding: 'utf8' }).trim());
const store = open({ dbPath: file });
const prefix = 'candidate-1230-';
const target = { id: prefix+'ready', title: 'test', status: 'ready', priority: 'normal', position: 1,
  createdAt: 1, updatedAt: 1, labels: [], agentId: prefix+'agent' };
await store.cards.register(target.id, { version: 1, card: target });
db.exec("PRAGMA temp_store=MEMORY; BEGIN");
const insert = db.prepare("INSERT INTO workboard_cards (id,board_id,title,priority,position,created_at,updated_at,status,agent_id,notes) VALUES (?, 'default','test','normal',1,?,?,?, ?,?)");
const notes = 'x'.repeat(5600);
for (let i=1; i<=71000; i++) insert.run(prefix+i,i,i,i<=18?'running':'done',target.agentId,notes);
db.exec("COMMIT");
let reference;
for (const phase of ['base','apply','rollback']) {
  if (phase !== 'base') apply(phase);
  const times = [];
  for (let iteration = 0; iteration < 5; iteration++) {
    const start = performance.now();
    const delayed = new Promise(resolve => setTimeout(() => resolve(Math.round(performance.now()-start)), 1));
    const holders = (await store.cards.listOwnerSlotCandidates()).map(c=>c.id);
    for (let i=0; i<3; i++) {
      const next = { ...target, updatedAt: target.updatedAt + 1 };
      const claim = () => store.cards.claimIfOwnerAvailable(target.id,{version:1,card:next},target.updatedAt,target.agentId,Date.now());
      assert.equal(await claim(), 'updated');
      assert.equal(await claim(), 'conflict');
      target.updatedAt++;
      const recent = await store.cards.listRecentDoneCardsForAgent('default',target.agentId,target.id,5);
      assert.equal(recent.length,5);
      const result = [holders,recent.map(c=>c.id).sort()];
      reference ??= result;
      assert.deepEqual(result,reference);
    }
    times.push(await delayed);
  }
  const timerMs = [...times].sort((a,b)=>a-b)[2];
  const reopened = open({ dbPath: file });
  assert.deepEqual((await reopened.cards.listOwnerSlotCandidates()).map(c=>c.id),reference[0]);
  reopened.close();
  console.log(JSON.stringify({phase,timerMs,times,holders:reference[0].length,claims:15,conflicts:15,recent:5,reopened:true}));
}
store.close();
db.close();
