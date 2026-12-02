// Card templates are data files, read every time a card is sent, so changing
// how a card looks is replacing a file: no new plugin code, no restart.
//
// Lookup, first readable valid file wins:
//   1. <pluginRoot>/templates/<name>.json   operator override, edited in place
//   2. <releaseDir>/templates/<name>.json   shipped with the running rev
//   3. the built-in copy below               when both are missing or broken
//
// Template language (JSON in, JSON out):
//   "{{var}}" inside any string is replaced by the variable's text;
//   a string that is exactly "{{var}}" is replaced by the variable's value
//   (objects too: "icon": "{{headerIcon}}"); a missing value drops the key;
//   an array element with "$if": "var" is kept only when var is truthy
//   (the "$if" key itself is removed).
import fs from "node:fs";
import path from "node:path";

const NAME_PATTERN = /^[a-z0-9-]+$/u;
const WHOLE = /^\{\{(\w+)\}\}$/u;

export function renderTemplate(template, vars) {
  const walk = (node) => {
    if (typeof node === "string") {
      const whole = WHOLE.exec(node);
      if (whole) return vars[whole[1]] ?? undefined;
      return node.replace(/\{\{(\w+)\}\}/gu, (_, key) => (vars[key] === undefined || vars[key] === null ? "" : String(vars[key])));
    }
    if (Array.isArray(node)) {
      return node
        .filter((item) => !(item && typeof item === "object" && !Array.isArray(item) && "$if" in item && !vars[item.$if]))
        .map(walk)
        .filter((item) => item !== undefined);
    }
    if (node && typeof node === "object") {
      const out = {};
      for (const [key, value] of Object.entries(node)) {
        if (key === "$if") continue;
        const rendered = walk(value);
        if (rendered !== undefined) out[key] = rendered;
      }
      return out;
    }
    return node;
  };
  return walk(template);
}

/** A Feishu card 2.0 template must at least be an object with schema 2.0 and a body. */
function validCard(value) {
  return value && typeof value === "object" && value.schema === "2.0" && value.body && Array.isArray(value.body.elements);
}

/**
 * The template `name` from the first directory that has a valid copy, else
 * `fallback`. Returns { template, source } where source says which was used.
 */
export function loadTemplate(name, { dirs = [], fallback, onError } = {}) {
  if (!NAME_PATTERN.test(name)) throw new TypeError(`bad template name ${name}`);
  for (const dir of dirs.filter(Boolean)) {
    const file = path.join(dir, `${name}.json`);
    let raw;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") onError?.(`${file}: ${error.message}`);
      continue;
    }
    try {
      const parsed = JSON.parse(raw);
      if (validCard(parsed)) return { template: parsed, source: file };
      onError?.(`${file}: not a Feishu card 2.0 template`);
    } catch (error) {
      onError?.(`${file}: ${error.message}`);
    }
  }
  return { template: fallback, source: "built-in" };
}

// Built-in copies of templates/*.json, used only when no file is readable.
// tests/card-templates.test.mjs keeps them identical to the shipped files.
export const BUILTIN_TEMPLATES = {
  "feishu-pairing-card": {
    schema: "2.0",
    config: { update_multi: true, width_mode: "default", summary: { content: "连接你的 Chrome" } },
    header: {
      title: { tag: "plain_text", content: "连接你的 Chrome" },
      subtitle: { tag: "plain_text", content: "{{minutes}} 分钟内有效 · 只能用一次" },
      template: "indigo",
      padding: "12px 12px 12px 12px",
    },
    body: {
      padding: "12px 12px 20px 12px",
      vertical_spacing: "12px",
      elements: [
        { tag: "markdown", content: "连上后，V 可以在你授权的范围内使用这台电脑上的 Chrome，随时可以在插件里断开。", margin: "0px" },
        {
          tag: "column_set",
          flex_mode: "none",
          columns: [
            {
              tag: "column",
              width: "weighted",
              weight: 1,
              background_style: "grey-50",
              padding: "12px 12px 12px 12px",
              vertical_spacing: "4px",
              elements: [
                { tag: "markdown", content: "**1**　在电脑上点下面的按钮，用 Chrome 打开" },
                { tag: "markdown", content: "**2**　按页面提示装好 V Browser 插件" },
                { tag: "markdown", content: "**3**　在插件里确认，点「连接」" },
              ],
            },
          ],
        },
        {
          tag: "button",
          text: { tag: "plain_text", content: "在 Chrome 中打开" },
          type: "primary_filled",
          size: "large",
          width: "fill",
          behaviors: [
            { type: "open_url", default_url: "{{pairingUrl}}", pc_url: "{{pairingUrl}}", android_url: "{{pairingUrl}}", ios_url: "{{pairingUrl}}" },
          ],
        },
        {
          tag: "collapsible_panel",
          expanded: false,
          header: {
            title: { tag: "markdown", content: "<font color='grey'>打不开？</font>" },
            icon_position: "right",
            icon_expanded_angle: -180,
          },
          vertical_spacing: "4px",
          elements: [
            { tag: "markdown", content: "<font color='grey'>把这个链接复制到电脑上的 Chrome 里打开：</font>", text_size: "notation" },
            { tag: "markdown", content: "```\n{{pairingUrl}}\n```" },
            { $if: "manualPairingString", tag: "markdown", content: "<font color='grey'>或者在 V Browser 插件里粘贴配对码：</font>", text_size: "notation" },
            { $if: "manualPairingString", tag: "markdown", content: "```\n{{manualPairingString}}\n```" },
          ],
        },
      ],
    },
  },
  "feishu-pairing-connected": {
    schema: "2.0",
    config: { update_multi: true, width_mode: "default", summary: { content: "已连接你的 Chrome" } },
    header: {
      title: { tag: "plain_text", content: "已连接你的 Chrome ✓" },
      subtitle: { tag: "plain_text", content: "{{deviceLabel}}" },
      template: "indigo",
      padding: "12px 12px 12px 12px",
    },
    body: {
      padding: "12px 12px 20px 12px",
      elements: [
        { tag: "markdown", content: "现在可以让 V 用这台 Chrome 了。不想用时，在 V Browser 插件里点「断开」。" },
      ],
    },
  },
  "feishu-pairing-expired": {
    schema: "2.0",
    config: { update_multi: true, width_mode: "default", summary: { content: "连接链接已过期" } },
    header: {
      title: { tag: "plain_text", content: "连接链接已过期" },
      subtitle: { tag: "plain_text", content: "这个链接已经不能用了" },
      template: "grey",
      padding: "12px 12px 12px 12px",
    },
    body: {
      padding: "12px 12px 20px 12px",
      elements: [
        { tag: "markdown", content: "<font color='grey'>还想连接的话，跟 V 说一声，它会再发一个。</font>" },
      ],
    },
  },
};

/** Render a card by name: template files first, then the built-in copy. */
export function renderCard(name, vars, { dirs = [], onError } = {}) {
  const { template, source } = loadTemplate(name, { dirs, fallback: BUILTIN_TEMPLATES[name], onError });
  return { card: renderTemplate(template, vars), source };
}
