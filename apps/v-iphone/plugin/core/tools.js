// Four tools on the owner's iPhone through Poki (v-voice lib/iphone): look, do (with an intent), the
// skill library, and handing a whole task to Poki's own agent. Owner only; the arguments are explicit and never rewritten
// by a hook (Codex refuses rewritten calls). Descriptions stay short: /neon's tool budget is shared.
import { createIphoneClient, IphoneEntryError } from "./client.js";
import { describeContext, isPhoneOwner, resolveActor } from "./identity.js";

export const TOOL_NAMES = ["iphone_look", "iphone_do", "iphone_skills", "iphone_ask_poki"];

const OWNER_ONLY = "只有手机主人本人发起时可用。";
// How V learns a phone task once and then hands it over (handover 12-06; Poki's order 12-07: save
// before finish, since finish or the idle timeout ends the recorded task).
const LEARN_THEN_REPLAY = "新的或难的手机任务先用 iphone_look/iphone_do 一步步做通，做成后先 iphone_skills save 存成技能，再 iphone_do {actions:[],finish:true}；以后同类的事用 iphone_ask_poki 或 {\"run\":\"技能名\"} 一步重放。";

export const TOOL_DEFINITIONS = {
  iphone_look: {
    label: "iPhone Look",
    description: `读手机主人 iPhone 的当前屏幕（经手机上的 Poki）：前台 App 和带编号的元素。${OWNER_ONLY}`,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: { full: { type: "boolean", description: "true 读全部元素（默认只读可见部分）" } },
    },
  },
  iphone_do: {
    label: "iPhone Do",
    description:
      `在手机主人的 iPhone 上执行 Poki 动作，返回之后的屏幕。动作例：{"launch":"微信"} {"tap":12} {"type":"文字","ref":3} {"key":"return"} {"swipe":"up"} {"back":true} {"scroll_to":"文字"} {"run":"技能名"}；能预见的几步放进同一次。` +
      `结果 unknown 表示可能已执行，先 iphone_look，不要重复。发消息、付款、删除前 Poki 会请本人在手机上批准，不要绕过。任务做完用 finish:true 收尾（之前先存技能）。${OWNER_ONLY}`,
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["actions", "intent"],
      properties: {
        // additionalProperties: true is required: the Codex harness's strict-compat pass turns an object
        // without it into one that accepts no keys at all, so {"tap":2} would be refused there.
        actions: { type: "array", maxItems: 20, items: { type: "object", additionalProperties: true }, description: "Poki 动作列表；只收尾时为空并带 finish" },
        intent: { type: "string", minLength: 1, maxLength: 200, description: "这一步要达成什么，一句话（必填）" },
        finish: { type: "boolean", description: "true：本人的任务做完了，手机回到开始时的 App" },
      },
    },
  },
  iphone_skills: {
    label: "iPhone Skills",
    description: `Poki 的技能库。save 把本任务开始以来的 do 动作存成技能（name、description；expect 是结束时屏幕上应有的字）；list/show/edit/forget 管理已存的。${OWNER_ONLY}`,
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["list", "show", "save", "edit", "forget"] },
        name: { type: "string" },
        description: { type: "string" },
        rename: { type: "string" },
        expect: { type: "array", items: { type: "string" } },
        read: { type: "array", items: { type: "string" }, description: "重放时要报出值的标签" },
        steps: { type: "string", description: "edit：show 给出的步骤 JSON" },
      },
    },
  },
  iphone_ask_poki: {
    label: "iPhone Ask Poki",
    description:
      `把一件手机上的事整件交给 iPhone 上 Poki 自己的智能体（用主人的模型和已存技能）。task 写全：App、名字、要输入的原文，Poki 不能反问。` +
      `回 working: 时稍后用 {"check":true} 取结果。${LEARN_THEN_REPLAY}${OWNER_ONLY}`,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        task: { type: "string", maxLength: 1000, description: "要在手机上做的事，一句完整的话" },
        check: { type: "boolean", description: "true：取上一件交出去的事的结果" },
      },
    },
  },
};

/** Validates the explicit arguments into the entry's operation; throws a model-facing message. */
export function operationFor(name, params = {}) {
  const p = params && typeof params === "object" && !Array.isArray(params) ? params : {};
  if (name === "iphone_look") {
    return ["iphone.look", p.full === true ? { full: true } : {}];
  }
  if (name === "iphone_do") {
    const intent = typeof p.intent === "string" ? p.intent.trim() : "";
    if (!Array.isArray(p.actions) || p.actions.length > 20 || (p.actions.length === 0 && p.finish !== true)) throw new Error("iphone_do needs actions: 1 to 20 Poki actions (or none with finish: true).");
    if (p.actions.some((a) => !a || typeof a !== "object" || Array.isArray(a))) throw new Error("Each Poki action is an object, e.g. {\"tap\":12}.");
    if (!intent || intent.length > 200) throw new Error("iphone_do needs intent: one sentence (at most 200 characters) saying what this step is for.");
    return ["iphone.do", { actions: p.actions, intent, ...(p.finish === true ? { finish: true } : {}) }];
  }
  if (name === "iphone_skills") {
    const action = p.action;
    if (!["list", "show", "save", "edit", "forget"].includes(action)) throw new Error("iphone_skills action is list, show, save, edit or forget.");
    const args = { action };
    for (const key of ["name", "description", "rename", "steps"]) if (typeof p[key] === "string") args[key] = key === "steps" ? p[key] : p[key].trim();
    for (const key of ["expect", "read"]) if (Array.isArray(p[key])) args[key] = p[key].filter((x) => typeof x === "string");
    if (action !== "list" && !args.name) throw new Error(`iphone_skills ${action} needs name.`);
    return ["iphone.skills", args];
  }
  if (name === "iphone_ask_poki") {
    if (p.check === true) return ["iphone.ask", { check: true }];
    const task = typeof p.task === "string" ? p.task.trim() : "";
    if (!task || task.length > 1000) throw new Error("iphone_ask_poki needs task (one complete sentence, at most 1000 characters), or check: true.");
    return ["iphone.ask", { task }];
  }
  throw new Error(`Unknown iPhone tool ${name}`);
}

const STATUS_HINT = {
  offline: "手机上的 Poki 没有连到 V（Poki 要开着并连着 V 的服务地址）。",
  unavailable: "手机上 Poki 自己的智能体没开或没设模型（Poki 设置里打开 ask_poki 工具并选好模型，重启 Poki）。",
  unknown: "和手机的连接中断，这一步可能已经执行了：先 iphone_look 看清楚，不要重复。",
  cancelled: "已取消；手机上可能已经执行了。",
  busy: "不要连续重试，过一会儿再试。",
};

/** The entry's answer as the model reads it: a status line, then Poki's own text. */
export function formatAnswer(body) {
  const result = body?.result ?? {};
  const head = [`status: ${body?.status ?? "failed"}`, result.front ? `front: ${result.front}` : null, Number.isFinite(result.ms) ? `ms: ${result.ms}` : null].filter(Boolean).join("  ");
  const text = typeof result.text === "string" && result.text ? result.text : typeof result.message === "string" ? result.message : "";
  const hint = STATUS_HINT[body?.status] ?? "";
  return [head, text, hint && !text.includes(hint) ? hint : ""].filter(Boolean).join("\n");
}

/** Registers the three tools. config: {endpoint, tokenFile, owners, timeoutMs}. */
export function registerIphoneTools(api, config = {}, { client = null } = {}) {
  const owners = Array.isArray(config.owners) ? config.owners.filter((x) => typeof x === "string" && x.includes(":")) : [];
  let entry = client;
  const getClient = () => (entry ??= createIphoneClient({ endpoint: config.endpoint, tokenFile: config.tokenFile, timeoutMs: config.timeoutMs }));
  for (const name of TOOL_NAMES) {
    const def = TOOL_DEFINITIONS[name];
    api.registerTool(
      (context) => ({
        name,
        label: def.label,
        description: def.description,
        parameters: def.parameters,
        async execute(_toolCallId, params, signal) {
          const actor = resolveActor(context ?? {});
          if (!isPhoneOwner(actor, owners)) {
            api.logger?.warn?.(`v-iphone: ${name} refused for ${actor ? "a non-owner sender" : "a turn without a channel sender"} (${describeContext(context ?? {})})`);
            throw new Error("Refused: the iPhone belongs to its owner and only the owner can use it. This request did not come from the owner; tell the requester you cannot operate the owner's phone for them. Do not try other tools to reach the phone.");
          }
          const [operation, args] = operationFor(name, params);
          let body;
          try {
            body = await getClient().request(operation, args, { signal });
          } catch (error) {
            if (error instanceof IphoneEntryError) {
              const answer = formatAnswer({ status: error.code, result: { message: error.message } });
              return { content: [{ type: "text", text: answer }], details: { status: error.code } };
            }
            throw error;
          }
          api.logger?.info?.(`v-iphone: ${name} status=${body?.status} ms=${body?.result?.ms ?? "?"}`);
          return { content: [{ type: "text", text: formatAnswer(body) }], details: { status: body?.status, front: body?.result?.front ?? null } };
        },
      }),
      { name },
    );
  }
}
