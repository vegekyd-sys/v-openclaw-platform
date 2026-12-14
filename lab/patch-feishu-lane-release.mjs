import assert from 'node:assert/strict';

// A Feishu chat's later messages are no longer held at the ingress gate while V runs a long turn
// (V 2026-12-14).
//
// The durable Feishu ingress serializes events per chat lane (`chat:<oc_…>`). Core's drain keeps a
// claim on its lane until the message's turn is adopted, unless the channel passes
// `deferredLaneOccupancy: "release"` (Telegram and Slack do; V's Feishu plugin did not). A message
// that arrives while the chat already has a turn running is queued behind it as a followup, so its
// claim held the lane for the whole running turn and every later message in that chat waited in the
// spool, unreceived: on 2026-12-14 the /vds customer group oc_4b0cdddd… had messages received 3–11
// minutes after they were sent, one per finished turn. When the wait passed the 5-minute claim→adoption
// watchdog, the queued followup was aborted and the spool redelivery was swallowed by the still-held
// dedupe claim ("dropping inflight event"): 32 such stalls on V from 2026-12-04 to 12-14, 29 of the
// messages never reached the agent.
//
// feishu-lane-release-v1 (source: vegekyd-sys/openclaw-versa versa/port-feishu-lane-release-20261214,
// on V's Feishu lineage 9d4e383b30c; upstream openclaw 2f504abebdd "acknowledge followups during
// active work" for the lane part):
//   1. the drain releases a chat lane once a message is queued behind active work; delivery waits for
//      that real handoff (queued, adopted or abandoned) so debounce buffering keeps chat order;
//   2. while a message waits in the queue its claim sends a heartbeat every third of the watchdog
//      window, so a long turn no longer times out the messages queued behind it (capped at 2 hours);
//   3. a claim aborted before adoption releases its dedupe claim, so the spool's redelivery is
//      handled instead of dropped as in flight;
//   4. a message queued behind active work gets an "OnIt" reaction at once, the visible receipt
//      (OPENCLAW_FEISHU_QUEUED_ACK_EMOJI=<emoji_type> changes it, "off" turns it off).

export const MARKER = 'feishu-lane-release-v1';

function replaceExactlyOnce(source, before, after, label) {
  assert.equal(source.split(before).length, 2, `Expected exactly one ${label}`);
  return source.replace(before, after);
}

const DELIVER_BEFORE = `		deliver: async (rawEnvelope, lifecycle, claim) => {
			const abandonHandlers = /* @__PURE__ */ new Set();
			const wrappedLifecycle = {
				...lifecycle,
				onAdopted: lifecycle.onAdopted,
				onAbandoned: async () => {
					await Promise.allSettled([...abandonHandlers].map(async (handler) => await handler()));
					await lifecycle.onAbandoned();
				},
				registerAbandonHandler: (handler) => {
					abandonHandlers.add(handler);
					return () => abandonHandlers.delete(handler);
				}
			};
			activeLifecycles.set(claim.id, wrappedLifecycle);
			try {
				const result = await options.dispatcher.invoke(parseRawEnvelope(rawEnvelope), { needCheck: false });
				if (!isRecord$1(result)) return;
				if (result.kind === "deferred") return { kind: "deferred" };
`;

const DELIVER_AFTER = `		deliver: async (rawEnvelope, lifecycle, claim) => {
			const abandonHandlers = /* @__PURE__ */ new Set();
			// ${MARKER}: the handoff is the reply pipeline's verdict (queued, adopted or abandoned); a
			// queued claim keeps its watchdog alive with heartbeats until its turn adopts it.
			const queuedAckHandlers = /* @__PURE__ */ new Set();
			let resolveHandoff;
			const handoff = new Promise((resolve) => {
				resolveHandoff = resolve;
			});
			let heartbeat;
			let handoffSettled = false;
			let queued = false;
			const stopHeartbeat = () => {
				if (heartbeat) clearInterval(heartbeat);
				heartbeat = void 0;
			};
			const settleHandoff = () => {
				handoffSettled = true;
				stopHeartbeat();
				resolveHandoff();
			};
			const startHeartbeat = () => {
				if (heartbeat || handoffSettled || lifecycle.abortSignal.aborted || typeof lifecycle.onDeferredHeartbeat !== "function") return;
				const startedAt = Date.now();
				heartbeat = setInterval(() => {
					if (lifecycle.abortSignal.aborted || Date.now() - startedAt > V_FEISHU_QUEUED_HEARTBEAT_MAX_MS) {
						stopHeartbeat();
						return;
					}
					lifecycle.onDeferredHeartbeat();
				}, Math.max(1e3, Math.floor((options.adoptionStallTimeoutMs ?? DEFAULT_INGRESS_ADOPTION_STALL_MS) / 3)));
				heartbeat.unref?.();
			};
			lifecycle.abortSignal.addEventListener("abort", stopHeartbeat, { once: true });
			const wrappedLifecycle = {
				...lifecycle,
				onAdopted: async () => {
					try {
						await lifecycle.onAdopted();
					} finally {
						settleHandoff();
					}
				},
				onDeferred: () => {
					const accepted = lifecycle.onDeferred();
					if (accepted !== false && !handoffSettled) {
						queued = true;
						startHeartbeat();
						for (const handler of queuedAckHandlers) try {
							handler();
						} catch {}
						queuedAckHandlers.clear();
					}
					resolveHandoff();
					return accepted;
				},
				onAbandoned: async () => {
					try {
						await Promise.allSettled([...abandonHandlers].map(async (handler) => await handler()));
						await lifecycle.onAbandoned();
					} finally {
						settleHandoff();
					}
				},
				...typeof lifecycle.onFailed === "function" ? { onFailed: async (error) => {
					try {
						await lifecycle.onFailed(error);
					} finally {
						settleHandoff();
					}
				} } : {},
				...typeof lifecycle.onCancelled === "function" ? { onCancelled: async () => {
					try {
						await lifecycle.onCancelled();
					} finally {
						settleHandoff();
					}
				} } : {},
				registerAbandonHandler: (handler) => {
					abandonHandlers.add(handler);
					return () => abandonHandlers.delete(handler);
				},
				registerQueuedAckHandler: (handler) => {
					queuedAckHandlers.add(handler);
					return () => queuedAckHandlers.delete(handler);
				}
			};
			activeLifecycles.set(claim.id, wrappedLifecycle);
			try {
				const result = await options.dispatcher.invoke(parseRawEnvelope(rawEnvelope), { needCheck: false });
				if (!isRecord$1(result)) return;
				if (result.kind === "deferred") {
					// ${MARKER}: debounce buffering is not reply admission; keep the lane until the handoff.
					if (!lifecycle.abortSignal.aborted) await new Promise((resolve) => {
						const onAbort = () => resolve();
						lifecycle.abortSignal.addEventListener("abort", onAbort, { once: true });
						handoff.then(() => {
							lifecycle.abortSignal.removeEventListener("abort", onAbort);
							resolve();
						});
					});
					if (lifecycle.abortSignal.aborted && !handoffSettled && !queued) {
						await wrappedLifecycle.onAbandoned().catch(() => void 0);
						throw lifecycle.abortSignal.reason ?? /* @__PURE__ */ new Error("feishu ingress aborted before handoff");
					}
					return { kind: "deferred" };
				}
`;

const DRAIN_BEFORE = `		drain: {
			adoptionStallTimeoutMs: options.adoptionStallTimeoutMs ?? DEFAULT_INGRESS_ADOPTION_STALL_MS,
			resolveNonRetryableFailure: resolveFeishuIngressNonRetryableFailure,`;

const DRAIN_AFTER = `		drain: {
			deferredLaneOccupancy: "release", // ${MARKER}
			adoptionStallTimeoutMs: options.adoptionStallTimeoutMs ?? DEFAULT_INGRESS_ADOPTION_STALL_MS,
			resolveNonRetryableFailure: resolveFeishuIngressNonRetryableFailure,`;

const DURABLE_BEFORE = `function createFeishuDurableIngress(options) {
	let socketTerminator;`;

const DURABLE_AFTER = `// ${MARKER}: queued messages stop heartbeating after this long, so a lost handoff still ends in the watchdog.
const V_FEISHU_QUEUED_HEARTBEAT_MAX_MS = 2 * 60 * 60 * 1e3;
function vResolveFeishuQueuedAckEmoji() {
	const raw = (process.env.OPENCLAW_FEISHU_QUEUED_ACK_EMOJI ?? "OnIt").trim();
	return !raw || raw.toLowerCase() === "off" ? void 0 : raw;
}
async function vAddFeishuQueuedAckReaction({ cfg, accountId, messageId, emojiType, log }) {
	const account = resolveFeishuRuntimeAccount({
		cfg,
		accountId
	});
	if (!account.configured) return;
	try {
		await createFeishuClient(account).im.messageReaction.create({
			path: { message_id: messageId },
			data: { reaction_type: { emoji_type: emojiType } }
		});
	} catch (err) {
		log?.(\`feishu[\${accountId}]: queued receipt reaction failed for \${messageId}: \${String(err)}\`);
	}
}
function createFeishuDurableIngress(options) {
	let socketTerminator;`;

const HANDLER_BEFORE = `		if (claim.kind === "claimed" && turnAdoptionLifecycle) turnAdoptionLifecycle.registerAbandonHandler?.(() => {
			debounceEntry.abandoned = true;
			claim.handle.release({ error: /* @__PURE__ */ new Error("feishu-ingress-abandoned-before-flush") });
		});
`;

const HANDLER_AFTER = `${HANDLER_BEFORE}		// ${MARKER}: a claim the watchdog or shutdown aborts before adoption gives back its dedupe claim,
		// so the spool's redelivery is handled instead of dropped as in flight.
		if (claim.kind === "claimed" && turnAdoptionLifecycle?.abortSignal) {
			const releaseOnAbort = () => claim.handle.release({ error: /* @__PURE__ */ new Error("feishu-ingress-aborted-before-adoption") });
			if (turnAdoptionLifecycle.abortSignal.aborted) releaseOnAbort();
			else turnAdoptionLifecycle.abortSignal.addEventListener("abort", releaseOnAbort, { once: true });
		}
		const queuedAckEmoji = vResolveFeishuQueuedAckEmoji();
		if (queuedAckEmoji && messageId?.startsWith("om_")) turnAdoptionLifecycle?.registerQueuedAckHandler?.(() => {
			log(\`feishu[\${accountId}]: message \${messageId} queued behind active work; lane released, receipt \${queuedAckEmoji}\`);
			vAddFeishuQueuedAckReaction({
				cfg,
				accountId,
				messageId,
				emojiType: queuedAckEmoji,
				log
			});
		});
`;

export function patchMonitor(source) {
  if (source.includes(MARKER)) throw new Error(`${MARKER} already applied to monitor.account-WFdlCDhR.js`);
  let out = replaceExactlyOnce(source, DELIVER_BEFORE, DELIVER_AFTER, 'durable ingress deliver');
  out = replaceExactlyOnce(out, DRAIN_BEFORE, DRAIN_AFTER, 'durable ingress drain options');
  out = replaceExactlyOnce(out, DURABLE_BEFORE, DURABLE_AFTER, 'createFeishuDurableIngress');
  out = replaceExactlyOnce(out, HANDLER_BEFORE, HANDLER_AFTER, 'message handler abandon registration');
  return out;
}

export const FEISHU_DIST = 'npm/projects/openclaw-feishu-dc69f44688__openclaw-generation__g-f7df18f5e5ab9a05/node_modules/@openclaw/feishu/dist';
export const V_BYTES = '1058bb83ce91d1a17d1f0f9ae679fd0babde1c33f17f30998679315bca090030';
export const FILES = [
  // V's live bytes (feishu-block-media-v1 output, versa:9d4e383b30c).
  { name: 'monitor.account-WFdlCDhR.js', base: 'lab/release-files/feishu-block-media', target: FEISHU_DIST, before: V_BYTES, patch: patchMonitor },
];
