// Exercise the registered provider and status formatter in the disposable db91 runtime.
// Only HTTP is substituted. No live credentials, gateway, or state database required.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

const dist = join(process.env.VLAB_CANDIDATE_RUNTIME, 'openclaw/dist');
const { default: plugin } = await import(join(dist, 'extensions/xai/index.js'));
const { t: formatUsageReportLines, r: formatUsageWindowSummary } =
  await import(join(dist, 'provider-usage.format-BWh4p3OY.js'));
let provider;
const ignore = () => {};
plugin.register({
  registerProvider(entry) { provider = entry; },
  registerModelCatalogProvider: ignore,
  registerWebSearchProvider: ignore,
  registerMediaUnderstandingProvider: ignore,
  registerVideoGenerationProvider: ignore,
  registerImageGenerationProvider: ignore,
  registerSpeechProvider: ignore,
  registerRealtimeTranscriptionProvider: ignore,
  registerRealtimeVoiceProvider: ignore,
  registerTool: ignore,
});
assert.equal(provider.id, 'xai');

const now = Date.now();
const start = new Date(now - 3600_000).toISOString();
const end = new Date(Date.parse(start) + 7 * 86400_000).toISOString();
const weekly = {
  currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start, end },
  isUnifiedBillingUser: true, billingPeriodStart: start, billingPeriodEnd: end,
  onDemandCap: { val: 0 }, onDemandUsed: { val: 0 }, prepaidBalance: { val: 0 },
};

async function usage(config, status = 200) {
  let hits = 0;
  const snapshot = await provider.fetchUsageSnapshot({
    token: 'fixture', timeoutMs: 3000,
    fetchFn: async (url, init) => {
      hits++;
      assert.equal(String(url), 'https://cli-chat-proxy.grok.com/v1/billing?format=credits');
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture');
      return Response.json({ config }, { status });
    },
  });
  assert.equal(hits, 1);
  return snapshot;
}

test('the registered Grok provider shows an unused weekly pool in both status formats', async () => {
  const result = await usage(weekly);
  assert.deepEqual(result.windows, [{ label: 'Weekly', usedPercent: 0, resetAt: Date.parse(end) }], result.error);
  const lines = formatUsageReportLines({ providers: [result] }, { now });
  assert.match(lines.join('\n'), /Weekly: 100% left .*resets/);
  assert.match(formatUsageWindowSummary(result, { now, includeResets: true }), /Weekly 100% left .+/);
  console.log(lines.join('\n'));
});

test('reported percentages take precedence, including exhaustion', async () => {
  for (const used of [0, 27.5, 100]) {
    const result = await usage({ ...weekly, creditUsagePercent: used });
    assert.equal(result.windows[0].usedPercent, used);
  }
});

test('incomplete, malformed and rejected responses never turn into full quota', async () => {
  for (const config of [{}, { ...weekly, isUnifiedBillingUser: false },
    { ...weekly, creditUsagePercent: null }, { ...weekly, creditUsagePercent: -1 },
    { ...weekly, onDemandCap: undefined },
    { ...weekly, onDemandUsed: { val: 2 } },
    { ...weekly, prepaidBalance: {} },
    { ...weekly, currentPeriod: { ...weekly.currentPeriod, type: 'USAGE_PERIOD_TYPE_MONTHLY' } },
    { ...weekly, billingPeriodEnd: start }, { ...weekly, productUsage: [{ usagePercent: 7 }] },
    { ...weekly, includedUsed: 10 }, { ...weekly, totalUsed: 1 },
    ...[-8, 1].map(days => {
      const from = new Date(now + days * 86400_000).toISOString();
      const to = new Date(Date.parse(from) + 7 * 86400_000).toISOString();
      return { ...weekly, billingPeriodStart: from, billingPeriodEnd: to,
        currentPeriod: { ...weekly.currentPeriod, start: from, end: to } };
    }),
  ]) {
    assert.equal((await usage(config)).error, 'No usage data');
  }
  assert.deepEqual((await usage(weekly, 401)).windows, []);
});
