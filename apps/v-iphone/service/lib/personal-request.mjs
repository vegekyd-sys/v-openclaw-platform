// Only the dedicated owner service issues these. No signing key, proof or device
// credential is part of the model's tool arguments.
import {createPrivateKey, randomUUID, sign} from 'node:crypto';
import {lstatSync, readFileSync} from 'node:fs';

export function personalRequests(file, {clock = Date.now} = {}) {
  if (!file) return null;
  const st = lstatSync(file);
  if (!st.isFile() || (st.mode & 0o077) !== 0 || st.uid !== process.getuid()) throw Error('Owner request key requires a private, owned file.');
  const key = createPrivateKey(readFileSync(file));
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Unexpected owner request key type.');
  return (session, task) => {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/ui.test(session ?? '') ||
        typeof task !== 'string' || !task.trim() || task.trim() !== task || Buffer.byteLength(task) > 6000)
      throw Error('Invalid phone hand-off.');
    const id = randomUUID();
    const at = String(Math.floor(clock() / 1000));
    const payload = Buffer.from(['poki.personal-v.1',session,at,id,task].join('\n'));
    return {at,id,signature:sign(null,payload,key).toString('base64')};
  };
}
