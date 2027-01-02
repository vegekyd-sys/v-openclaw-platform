import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { prepareRunDir, listHttpMcpTools } from '../apps/v-antigravity/plugin/runtime.js';

function fixture(t, names) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-discovery-'));
  const mcpConfig = path.join(root, 'servers.json');
  const mcpServers = Object.fromEntries(names.map((name) => [name, { url: 'http://127.0.0.1/' + name }]));
  fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers }));
  const proxies = [];
  t.after(async () => {
    await Promise.all(proxies.map((proxy) => proxy.close()));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return {
    runRoot: path.join(root, 'sessions'),
    systemPrompt: 'test',
    hostArgs: { mcpConfig },
    acpServers: [],
    proxies,
  };
}

function transport(list, calls = []) {
  return async (url, init) => {
    const name = new URL(url).pathname.slice(1);
    const { method } = JSON.parse(init.body);
    calls.push([name, method, init.headers['mcp-session-id']]);
    const result = method === 'tools/list' ? { tools: await list(name) } : {};
    return { headers: { get: () => name }, text: async () => JSON.stringify({ result }) };
  };
}

test('concurrent CLI sessions keep the correct tool manual for identically named tools', async (t) => {
  const labels = ['first-session', 'second-session'];
  const dirs = await Promise.all(
    labels.map((label) =>
      prepareRunDir({
        ...fixture(t, [label]),
        fetchImpl: transport(() => [
          { name: 'lookup', description: label.repeat(6000), inputSchema: { type: 'object' } },
        ]),
      }),
    ),
  );
  for (const [i, dir] of dirs.entries()) {
    const manualDir = path.join(dir, '.agents', 'tool-manuals');
    const files = fs.readdirSync(manualDir);
    assert.equal(files.length, 1);
    const manual = fs.readFileSync(path.join(manualDir, files[0]), 'utf8');
    assert(manual.includes(labels[i]), 'manual must be owned by its run');
    assert(!manual.includes(labels[1 - i]), 'foreign tool schema in this turn');
  }
});

test('MCP discovery overlaps 3 servers, preserves per-server ordering and isolates errors', async (t) => {
  const names = ['left', 'fails', 'right', 'last'];
  const options = fixture(t, names);
  const calls = [];
  const { promise, resolve } = Promise.withResolvers();
  const entered = [];
  const pending = prepareRunDir({
    ...options,
    mcpTools: ['lookup'],
    fetchImpl: transport(async (name) => {
      entered.push(name);
      await promise;
      if (name === 'fails') throw new Error('synthetic offline');
      return [{ name: 'lookup' }, { name: 'excluded' }];
    }, calls),
  });
  await setImmediate();
  const beforeRelease = [...entered];
  resolve();
  const dir = await pending;
  assert.deepEqual(beforeRelease, names.slice(0, 3));
  assert.deepEqual(
    options.acpServers.map((s) => s.name),
    names,
  );
  const { mcpServers } = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'mcp_config.json')));
  for (const name of names) {
    assert.deepEqual(
      calls.filter((c) => c[0] === name).map((c) => c.slice(1)),
      [
        ['initialize', undefined],
        ['notifications/initialized', name],
        ['tools/list', name],
      ],
    );
    assert.deepEqual(Object.keys(mcpServers[name].tools ?? {}), name === 'fails' ? [] : ['lookup']);
  }
});

test('list helper still returns names, with no mutable cross-request result', async () => {
  const fetchImpl = transport(() => [{ name: 'example' }, { invalid: true }]);
  assert.deepEqual(await listHttpMcpTools({ url: 'http://127.0.0.1/test' }, fetchImpl), ['example']);
  assert.deepEqual(await listHttpMcpTools({ command: 'local' }, fetchImpl), []);
  assert(!['lastSizes', 'lastTools', 'lastError'].some((key) => Object.hasOwn(listHttpMcpTools, key)));
});
