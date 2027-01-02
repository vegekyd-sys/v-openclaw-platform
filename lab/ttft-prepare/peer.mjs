// A second, unrelated Feishu session on the same private gateway. The
// candidate driver is a distinct process, so sending the probe isn't held
// back by the primary gateway's synchronous history read.
import assert from "node:assert/strict";
import * as S from "../candidate/inter-session-support.mjs";
import { REF } from "../../scripts/gemini-neon-alias.mjs";
import {
  shortTurn,
  matchedCard,
  displayParts,
  answer,
  checkHistory,
} from "../../tmp/prepare/base/checks.mjs";
import { firstVisibleBody } from "./evidence.mjs";

export async function peerProbe(candidate, events) {
  const { fake } = candidate;
  assert(candidate.platformMode === "mock" && process.env.ISC_FEISHU_MODE === "mock");
  assert.equal(fake.server.address().address, "127.0.0.1");
  const key = S.groupKey(S.GROUP_B);
  assert((await candidate.ensureSession(key, { model: REF })).ok);
  return async (i) => {
    const item = shortTurn(i, Number(process.env.MATH_SET) + 19);
    const mark = candidate.mark();
    const before = fake.snapshots.length;
    const initial = events().length;
    await S.sleep(800);
    const { at, messageId } = await candidate.humanInGroup(S.GROUP_B, { text: item.text });
    const ack = Date.now();
    const receipt = await S.until(
      () => {
        for (const { line } of candidate.lines.slice(mark)) {
          const index = line.indexOf("[firsttext-e2e.1] ");
          if (index < 0 || !line.includes(messageId)) continue;
          try {
            const r = JSON.parse(line.slice(line.indexOf("{", index), line.lastIndexOf("}") + 1));
            if (r.inboundMessageId === messageId) return r;
          } catch {}
        }
      },
      { timeoutMs: 135000, intervalMs: 70, label: "peer-receipt" },
    );
    const wire = events().slice(initial);
    const starts = wire.filter((x) => x.event === "session/prompt");
    const first = wire.find((x) => x.event === "agy-text");
    const modelEvents = wire.filter((x) =>
      ["session/resume-ack", "session/new-ack", "session/set_model"].includes(x.event),
    );
    const route =
      receipt.model === REF.split("/").at(-1) && receipt.agentRuntime === "antigravity-cli";
    const high = (i > 0 || modelEvents.length > 0) && modelEvents.every((x) => x.high);
    const snapshots = fake.snapshots.slice(before);
    const cards = fake
      .list(S.GROUP_B)
      .filter(
        (m) =>
          m.message_id !== messageId &&
          snapshots.some((s) => s.message.message_id === m.message_id),
      );
    const final = matchedCard(
      cards.map((message) => ({ message })),
      S.GROUP_B,
      item.want,
    );
    const prefix = firstVisibleBody(snapshots, cards, S.GROUP_B, (message) =>
      displayParts(message).map(answer),
    );
    const { messages } = await candidate.rpc("chat.history", { sessionKey: key, limit: 12 });
    const h = checkHistory(messages, { ...item, messageId, at });
    const send = starts[0]?.t;
    const ordered =
      receipt.receivedAtMs >= at &&
      receipt.runStartAtMs >= receipt.receivedAtMs &&
      send >= receipt.runStartAtMs &&
      first?.t >= send &&
      prefix >= first.t &&
      prefix <= receipt.endAtMs;
    const ok = Boolean(
      route &&
      high &&
      final &&
      cards.length === 1 &&
      ordered &&
      h.hasUser &&
      h.right &&
      h.toolOk &&
      starts.length === 1 &&
      !wire.some((e) => e.event === "native-tool"),
    );
    return {
      at,
      ok,
      route,
      high,
      cards: cards.length,
      durable: h.right,
      final: !!final,
      ordered,
      ack: ack - at,
      receive: receipt.receivedAtMs - at,
      prep: receipt.runStartAtMs - at,
      send: send - at,
      provider: first?.t - send,
      emit: prefix - first?.t,
      total: prefix - at,
    };
  };
}
