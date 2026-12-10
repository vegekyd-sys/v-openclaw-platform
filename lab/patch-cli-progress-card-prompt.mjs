import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// cli-progress-card-prompt-v1: CLI harnesses (claude-cli = /vcc, antigravity-cli = /neon) get the same progress-card
// adoption sentence the embedded attempt adds for Codex, the built-in runtime and the V worker. See
// lab/cli-progress-card-prompt.md.
//
// V, 2026-12-10: the Feishu work checklist renders the session progress card for every runtime, and both CLI harnesses
// reach progress_card over the loopback MCP bridge, but appendProgressCardSystemPrompt (embedded-agent) only runs in the
// embedded attempt. In 30 days 4 of 183 Claude Code sessions with >= 15 tool calls kept a card, 1 of 23 agy
// conversations did; Codex gets the sentence plus its native update_plan bridge.
//
// prepare.runtime: before buildCliAgentSystemPrompt, when this run's prompt tool surface (promptTools) offers
// progress_card, extraSystemPrompt goes through the same gates as the embedded attempt - progress_card allowed by
// kill switch / deny / profile / runtime allowlist (shouldIncludeProgressCardToolForOpenClawTools), not the agent's main
// session, a paired card renderer (hasPairedCardRenderer), not the utility model - and gets the same sentence. The
// binding hash (extraSystemPromptHash) is computed earlier from the caller's extra prompt and stays unchanged, so
// existing CLI bindings do not drift; claude-cli and antigravity-cli send the system prompt every turn.
// Side questions and control operations are untouched. Switch: OPENCLAW_V_CLI_PROGRESS_CARD_PROMPT=0.
// Source: versa/port-cli-progress-card-prompt-20261210 (src/agents/cli-runner/prepare.ts).

export const MARKER = 'cli-progress-card-prompt-v1';
export const ENV = 'OPENCLAW_V_CLI_PROGRESS_CARD_PROMPT';
export const SENTENCE =
  'During multi-step work, keep your progress card current with the progress_card tool; the user follows it instead of reading the transcript.';
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const PREPARE = 'prepare.runtime-D3AbdIWf.js';
export const BEFORE = {
  [PREPARE]: '58b970b347f61ee87fca55f37152818b17630a6bfa1ed042c36256a290fd6f99',
};
// Where the repository keeps V's live bytes (V 2026-12-10 11:5x CST, db91.6 core dist: equal to BEFORE, stock 9.1).
export const V_BYTES_DIR = {
  [PREPARE]: 'lab/release-files/cli-progress-card-prompt-base',
};

function replaceOnce(source, anchor, replacement, file) {
  const first = source.indexOf(anchor);
  assert.notEqual(first, -1, `${file}: anchor not found: ${anchor.slice(0, 120)}`);
  assert.equal(source.indexOf(anchor, first + 1), -1, `${file}: anchor not unique: ${anchor.slice(0, 120)}`);
  return source.slice(0, first) + replacement + source.slice(first + anchor.length);
}

export function patchPrepare(source) {
  assert(!source.includes(MARKER), `${PREPARE}: already patched (${MARKER})`);
  let out = replaceOnce(source, `import { S as resolveWorkspaceBootstrapRouting, x as isPrimaryBootstrapRun } from "./openclaw-tools-BODVdJQD.js";\n`,
    `import { S as resolveWorkspaceBootstrapRouting, c as shouldIncludeProgressCardToolForOpenClawTools, x as isPrimaryBootstrapRun } from "./openclaw-tools-BODVdJQD.js";
import { n as canonicalizeMainSessionAlias, r as resolveAgentMainSessionKey } from "./main-session-TZQkcBLs.js";
import { n as resolveUtilityModelRefForAgent } from "./utility-model-DITM0_NG.js";
import { a as hasPairedCardRenderer } from "./device-pairing-WbMm3LtM.js";
`, PREPARE);
  out = replaceOnce(out, `const defaultPrepareDeps = {`, `//#region cli-progress-card-prompt-v1 (src/agents/progress-card-system-prompt.ts, as in embedded-agent)
const PROGRESS_CARD_SYSTEM_PROMPT = ${JSON.stringify(SENTENCE)};
function isAgentMainSessionForProgressCard(params) {
	if (!params.sessionKey) return true;
	return canonicalizeMainSessionAlias({
		cfg: params.config,
		agentId: params.agentId,
		sessionKey: params.sessionKey
	}) === canonicalizeMainSessionAlias({
		cfg: params.config,
		agentId: params.agentId,
		sessionKey: resolveAgentMainSessionKey({
			cfg: params.config,
			agentId: params.agentId
		})
	});
}
async function appendProgressCardSystemPrompt(params) {
	if (!shouldIncludeProgressCardToolForOpenClawTools({
		agentId: params.agentId,
		agentSessionKey: params.sessionKey,
		config: params.config,
		modelId: params.modelId,
		modelProvider: params.provider,
		runtimeToolAllowlist: params.toolsAllow
	}) || isAgentMainSessionForProgressCard(params) || !await hasPairedCardRenderer()) return params.extraSystemPrompt;
	const provider = params.provider.trim().toLowerCase();
	const modelId = params.modelId.trim();
	const authProfileId = params.authProfileId?.trim();
	const modelRef = \`\${provider}/\${modelId}\${authProfileId ? \`@\${authProfileId}\` : ""}\`;
	if (resolveUtilityModelRefForAgent({
		cfg: params.config ?? {},
		agentId: params.agentId,
		primaryProvider: provider,
		primaryModelRef: modelRef
	}) === modelRef) return params.extraSystemPrompt;
	const existing = params.extraSystemPrompt?.trim();
	return existing ? \`\${existing}\\n\\n\${PROGRESS_CARD_SYSTEM_PROMPT}\` : PROGRESS_CARD_SYSTEM_PROMPT;
}
//#endregion
const defaultPrepareDeps = {`, PREPARE);
  out = replaceOnce(out, `\tloadManifestModelCatalog\n};\nconst prepareDeps`, `\tloadManifestModelCatalog,\n\tappendProgressCardSystemPrompt\n};\nconst prepareDeps`, PREPARE);
  out = replaceOnce(out, `		const builtSystemPrompt = isControlOperation ? "" : isSideQuestion ? extraSystemPrompt : buildCliAgentSystemPrompt({
			workspaceDir,
			cwd,
			config: params.config,
			defaultThinkLevel: params.thinkLevel,
			extraSystemPrompt,
`, `		// cli-progress-card-prompt-v1: CLI harnesses reach progress_card over the loopback MCP bridge but never got the
		// embedded attempt's adoption sentence. Same gates, and only when this run's prompt tool surface offers the tool.
		// The binding hash keeps excluding it. OPENCLAW_V_CLI_PROGRESS_CARD_PROMPT=0 leaves CLI prompts as before.
		const progressCardOffered = process.env.OPENCLAW_V_CLI_PROGRESS_CARD_PROMPT !== "0" && promptTools.some((tool) => normalizeToolPolicyName(tool.name) === "progress_card");
		const systemPromptExtra = skipsTurnPreparation || !progressCardOffered ? extraSystemPrompt : await prepareDeps.appendProgressCardSystemPrompt({
			agentId: sessionAgentId,
			authProfileId: effectiveAuthProfileId,
			config: params.config,
			extraSystemPrompt,
			modelId,
			provider: modelProvider,
			sessionKey: params.sessionKey,
			toolsAllow: runtimeToolsAllowPolicy
		}) ?? extraSystemPrompt;
		const builtSystemPrompt = isControlOperation ? "" : isSideQuestion ? extraSystemPrompt : buildCliAgentSystemPrompt({
			workspaceDir,
			cwd,
			config: params.config,
			defaultThinkLevel: params.thinkLevel,
			extraSystemPrompt: systemPromptExtra,
`, PREPARE);
  return out;
}

export function build(read) {
  const before = read(PREPARE);
  assert.equal(sha256(before), BEFORE[PREPARE], `${PREPARE}: not V's bytes`);
  return { [PREPARE]: patchPrepare(before) };
}
