import assert from 'node:assert/strict';
import test from 'node:test';
import {
  changes,
  parseAstraMode,
  routeAstraMode,
  sleepProgress,
} from '../lab/release-files/astra-persistent/patch.mjs';

test('session shortcuts and one-shot preserve task content', () => {
  for (const name of ['astrap', 'persistent', 'PERSISTENT']) {
    assert.deepEqual(parseAstraMode('/' + name), { level: 'persistent', once: false, task: '' });
    const task = '监控 /astra 直到明天\n不要执行 /stop';
    assert.deepEqual(parseAstraMode('/' + name + ' ' + task), { level: 'persistent', once: true, task });
  }
  for (const text of ['/astra', '/persistent off', ' /PERSISTENT  OFF\n']) {
    assert.deepEqual(parseAstraMode(text), { level: 'high', once: false, task: '' });
  }
  for (const text of [
    '/astra62',
    '/astraplus',
    '/persistent.txt',
    '看 /persistent',
    '/workspace/astrap',
    '/astra /think low',
    '> /persistent',
  ]) {
    assert.equal(parseAstraMode(text), undefined);
  }
});
test('uses existing command authority and requires the Astra alias', () => {
  const params = {
    commandText: '/astrap',
    agentText: '/astrap',
    modelAliases: ['astra'],
    canInterpretTextDirectives: true,
    isAuthorizedSender: true,
  };
  for (const denied of [
    { modelAliases: [] },
    { canInterpretTextDirectives: false },
    { isAuthorizedSender: false },
    { nativeCommand: 'model' },
  ]) {
    assert.equal(routeAstraMode({ ...params, ...denied }), undefined);
  }
});
test('sleep notice uses China time and handles invalid durations', () => {
  assert.match(sleepProgress({ durationMs: 60000 }, Date.UTC(2026, 11, 19, 15, 59, 30)), /00:00:30/);
  assert.match(sleepProgress({}), /等待中/);
  assert.doesNotMatch(sleepProgress({ durationMs: -1 }), /预计/);
});
test('refuse to patch an unknown bundle', () => {
  for (const patch of Object.values(changes)) assert.throws(() => patch('unexpected upstream change'), /anchor/);
});
test('one-shot retains the envelope and strips only the leading shortcut', () => {
  const commandText = '/persistent 检查 /model 和 /stop 的实现';
  const params = {
    commandText,
    agentText: '[历史] /persistent\n' + commandText,
    modelAliases: ['astra'],
    canInterpretTextDirectives: true,
    isAuthorizedSender: true,
  };
  const { directives, cleanedBody } = routeAstraMode(params, (cleaned) => ({ cleaned }));
  assert.equal(cleanedBody, '[历史] /persistent\n检查 /model 和 /stop 的实现');
  assert.equal(directives.cleaned, '检查 /model 和 /stop 的实现');
  assert.equal(directives.rawModelDirective, 'astra');
  assert.equal(directives.thinkLevel, 'persistent');
  assert.equal(directives.modelScope, 'session');
  assert.equal(directives.astraMode.once, true);
});
