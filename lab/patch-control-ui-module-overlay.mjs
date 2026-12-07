import assert from "node:assert/strict";

// control-ui-module-overlay-v1: the Gateway serves Control UI changes from openclaw-versa's ui/ source on
// top of the official 2026.9.1 Control UI (2026-12-06, first use: workboard-ui-paged).
//
// V serves the official release's Control UI: browsers cache every file under assets/ as immutable, and
// V's RTC chat bundle (control-ui-boot-chat-DWTSrxxk-rtc-v4.js) imports official chunk names. A rebuild of
// a changed ui/ renames all ~400 chunks (they import each other in a cycle). versa's
// versa/overlay-control-ui-modules.mjs instead writes only the changed modules, under new names, and lists
// them in dist/control-ui/module-overlay.json: `imports` maps an official asset to its replacement and
// `styles` lists changed stylesheets, which an import map cannot redirect.
//
// This patch is the dist translation of openclaw-versa src/gateway/control-ui.ts on
// versa/port-workboard-ui-paged-20261206: the RTC import map V injects into every document becomes one
// import map with the RTC entry plus the overlay's entries, and the overlay's stylesheets are linked at the
// end of <head> (after the document's own stylesheets, where Vite would append them). Without
// module-overlay.json, or with a malformed one, the document is exactly what V serves today.

export const MARKER = "control-ui-module-overlay-v1";

const RTC_FUNCTION = `function injectControlUiRtcImportMap(html, basePath) {
	const before = \`\${basePath}/assets/control-ui-boot-chat-DWTSrxxk.js\`;
	const after = \`\${basePath}/assets/control-ui-boot-chat-DWTSrxxk-rtc-v4.js\`;
	const importMap = \`<script type="importmap">\${JSON.stringify({ imports: { [before]: after } })}</script>\`;
	return html.replace(/(<script type="module")/, \`\${importMap}\\n    $1\`);
}`;

const OVERLAY_FUNCTIONS = `function injectControlUiRtcImportMap(html, basePath, moduleOverlay = null) {
	return injectControlUiImportMap(html, basePath, {
		rtc: true,
		overlay: moduleOverlay
	});
}
/** ${MARKER}: changed Control UI modules from versa's ui/, see versa/overlay-control-ui-modules.mjs. */
const CONTROL_UI_MODULE_OVERLAY_FILE = "module-overlay.json";
const CONTROL_UI_MODULE_OVERLAY_MAX_BYTES = 256 * 1024;
const CONTROL_UI_OVERLAY_SCRIPT_RE = /^assets\\/[A-Za-z0-9._~-]+\\.js$/;
const CONTROL_UI_OVERLAY_STYLE_RE = /^assets\\/[A-Za-z0-9._~-]+\\.css$/;
/** The overlay a Control UI root ships, or null when it has none or it is malformed. */
function readControlUiModuleOverlay(root) {
	let parsed;
	try {
		const file = path.join(root, CONTROL_UI_MODULE_OVERLAY_FILE);
		if (fs.statSync(file).size > CONTROL_UI_MODULE_OVERLAY_MAX_BYTES) return null;
		parsed = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object" || parsed.version !== 1) return null;
	const { imports, styles } = parsed;
	const overlay = {
		imports: {},
		styles: []
	};
	if (imports !== void 0) {
		if (!imports || typeof imports !== "object" || Array.isArray(imports)) return null;
		for (const [from, to] of Object.entries(imports)) {
			if (typeof to !== "string" || !CONTROL_UI_OVERLAY_SCRIPT_RE.test(from) || !CONTROL_UI_OVERLAY_SCRIPT_RE.test(to)) return null;
			overlay.imports[from] = to;
		}
	}
	if (styles !== void 0) {
		if (!Array.isArray(styles)) return null;
		for (const style of styles) {
			if (typeof style !== "string" || !CONTROL_UI_OVERLAY_STYLE_RE.test(style)) return null;
			overlay.styles.push(style);
		}
	}
	return overlay;
}
/** Puts the RTC redirect and the module overlay before the first module script. */
function injectControlUiImportMap(html, basePath, params) {
	const imports = {};
	if (params.rtc) imports[\`\${basePath}/assets/control-ui-boot-chat-DWTSrxxk.js\`] = \`\${basePath}/assets/control-ui-boot-chat-DWTSrxxk-rtc-v4.js\`;
	for (const [from, to] of Object.entries(params.overlay?.imports ?? {})) imports[\`\${basePath}/\${from}\`] = \`\${basePath}/\${to}\`;
	let next = html;
	if (Object.keys(imports).length > 0) {
		const importMap = \`<script type="importmap">\${JSON.stringify({ imports })}</script>\`;
		next = next.replace(/(<script type="module")/, \`\${importMap}\\n    $1\`);
	}
	const styles = (params.overlay?.styles ?? []).map((style) => \`<link rel="stylesheet" href="\${escapeHtmlAttribute(\`\${basePath}/\${style}\`)}">\`);
	if (styles.length > 0) next = next.replace(/(<\\/head>)/i, \`  \${styles.join("\\n    ")}\\n  $1\`);
	return next;
}`;

const SERVE_BEFORE = `async function serveResolvedIndexHtml(req, res, body, basePath, allowWasm, environment) {
	const normalizedBasePath = normalizeControlUiBasePath(basePath);
	const withBasePath = rewriteControlUiIndexHtmlAssetHrefs(body, normalizedBasePath);
	const withRtcImportMap = injectControlUiRtcImportMap(withBasePath, normalizedBasePath);`;
const SERVE_AFTER = `async function serveResolvedIndexHtml(req, res, body, basePath, allowWasm, environment, moduleOverlay = null) {
	const normalizedBasePath = normalizeControlUiBasePath(basePath);
	const withBasePath = rewriteControlUiIndexHtmlAssetHrefs(body, normalizedBasePath);
	const withRtcImportMap = injectControlUiRtcImportMap(withBasePath, normalizedBasePath, moduleOverlay);`;

const CALL_BEFORE = `		await serveResolvedIndexHtml(req, res, (await readAndCloseControlUiFile(safeFile)).toString("utf8"), basePath, terminalEnabled, opts?.config?.gateway?.controlUi?.environment);`;
const CALL_AFTER = `		await serveResolvedIndexHtml(req, res, (await readAndCloseControlUiFile(safeFile)).toString("utf8"), basePath, terminalEnabled, opts?.config?.gateway?.controlUi?.environment, readControlUiModuleOverlay(rootReal));`;

function replaceExactlyOnce(source, before, after, label) {
  assert.equal(source.split(before).length, 2, `Expected exactly one ${label}`);
  return source.replace(before, after);
}

export function patchControlUiModuleOverlay(source) {
  assert.equal(typeof source, "string", "Control UI server module must be text");
  if (source.includes(MARKER)) throw new Error(`${MARKER} already applied to control-ui-DhD7PO_6.js`);
  let out = replaceExactlyOnce(source, RTC_FUNCTION, OVERLAY_FUNCTIONS, "RTC import map function");
  out = replaceExactlyOnce(out, SERVE_BEFORE, SERVE_AFTER, "index document preparation");
  out = replaceExactlyOnce(out, CALL_BEFORE, CALL_AFTER, "index document response");
  return out;
}
