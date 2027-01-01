// Observe the private Gateway's own process registry without intercepting calls or changing it.
// No polling or model request is needed to prove the command opted out of background wakeups.
import { dirname, join } from 'node:path';
import { writeFileSync } from 'node:fs';
if (process.argv[1]?.endsWith('/openclaw/dist/index.js')) {
  const { m: listRunningSessions } = await import(join(dirname(process.argv[1]), 'bash-process-registry-BIq3VUFD.js'));
  const timer = setInterval(() => {
    for (const session of listRunningSessions()) {
      if (!session.command?.includes('voice-x-proof.py')) continue;
      writeFileSync(join(process.env.OPENCLAW_STATE_DIR, 'background.json'),
        JSON.stringify({ id: session.id, notify: session.notifyOnExit }), { flag: 'wx', mode: 0o600 });
      clearInterval(timer);
      break;
    }
  }, 50);
  timer.unref();
}
