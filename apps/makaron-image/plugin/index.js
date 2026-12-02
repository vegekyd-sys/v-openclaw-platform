import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';

import { DEFAULT_MODEL, MODELS, cliModel, editArgs } from './core/model.js';

const DEFAULT_NODE = '/usr/local/bin/node';
// /opt/makaron-cli-current follows the latest makaron-cli installed on V.
const DEFAULT_CLI = '/opt/makaron-cli-current/lib/node_modules/makaron-cli/bin/makaron.mjs';
const DEFAULT_WORKSPACE = '/home/openclaw/makaron-openclaw/.openclaw-local/workspace';
const OUTPUT_RE = /(?:^|\s)([^\s]+\.(?:png|jpg|jpeg|webp))(?:\s|$)/ig;

function cfg(api) {
  return api.pluginConfig || {};
}

function commandConfig(api) {
  const c = cfg(api);
  return {
    command: typeof c.command === 'string' && c.command.trim() ? c.command.trim() : DEFAULT_NODE,
    cliPath: typeof c.cliPath === 'string' && c.cliPath.trim() ? c.cliPath.trim() : DEFAULT_CLI,
    workspace: typeof c.workspace === 'string' && c.workspace.trim() ? c.workspace.trim() : DEFAULT_WORKSPACE,
  };
}

function hasMakaronAuth() {
  if (process.env.MAKARON_API_KEY) return true;
  const authPath = path.join(os.homedir(), '.makaron', 'auth.json');
  return fs.existsSync(authPath);
}

function extensionForMime(mimeType) {
  const mt = String(mimeType || '').toLowerCase();
  if (mt.includes('png')) return 'png';
  if (mt.includes('webp')) return 'webp';
  if (mt.includes('jpeg') || mt.includes('jpg')) return 'jpg';
  return 'png';
}

function mimeForPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

function shellQuoteForLog(args) {
  return args.map((arg) => {
    const s = String(arg);
    return /^[A-Za-z0-9_./:=@+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
  }).join(' ');
}

function runProcess(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timeoutMs = Math.max(1, Number(options.timeoutMs || 300000));
    const timer = setTimeout(() => {
      if (settled) return;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5000).unref?.();
      settled = true;
      reject(new Error(`makaron-cli edit timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`makaron-cli edit failed (${signal || `exit ${code}`}): ${stderr || stdout}`));
    });
  });
}

function parseOutputPath(text, workspace) {
  let match;
  let candidate = '';
  OUTPUT_RE.lastIndex = 0;
  while ((match = OUTPUT_RE.exec(text || ''))) candidate = match[1];
  if (!candidate) return '';
  const clean = candidate.replace(/^['"]|['"]$/g, '');
  return path.isAbsolute(clean) ? clean : path.resolve(workspace, clean);
}

function newestMakaronOutput(workspace, startMs) {
  try {
    const files = fs.readdirSync(workspace)
      .filter((name) => /^makaron-output-.*\.(png|jpe?g|webp)$/i.test(name))
      .map((name) => {
        const filePath = path.join(workspace, name);
        const stat = fs.statSync(filePath);
        return { filePath, mtimeMs: stat.mtimeMs };
      })
      .filter((entry) => entry.mtimeMs >= startMs - 1000)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    return files[0]?.filePath || '';
  } catch {
    return '';
  }
}

async function generateViaMakaronCli(req, api) {
  const c = commandConfig(api);
  if (!fs.existsSync(c.cliPath)) throw new Error(`makaron-cli not found at ${c.cliPath}`);
  fs.mkdirSync(c.workspace, { recursive: true });

  const tempDir = path.join(c.workspace, 'tmp', 'makaron-image-bridge');
  fs.mkdirSync(tempDir, { recursive: true });

  const model = cliModel(req.model);
  let tempInput = '';
  const inputs = Array.isArray(req.inputImages) ? req.inputImages : [];
  if (inputs.length > 0) {
    const first = inputs[0];
    const ext = extensionForMime(first.mimeType);
    tempInput = path.join(tempDir, `${Date.now()}-${randomUUID()}.${ext}`);
    fs.writeFileSync(tempInput, first.buffer);
  }
  const args = [c.cliPath, ...editArgs({ model, inputImage: tempInput, prompt: req.prompt })];

  const startMs = Date.now();
  api.logger.info?.(`makaron-image: running ${shellQuoteForLog([c.command, ...args.slice(0, -1), '<prompt>'])}`);
  const { stdout, stderr } = await runProcess(c.command, args, {
    cwd: c.workspace,
    timeoutMs: req.timeoutMs || 300000,
  });

  let outputPath = parseOutputPath(`${stdout}\n${stderr}`, c.workspace);
  if (!outputPath || !fs.existsSync(outputPath)) outputPath = newestMakaronOutput(c.workspace, startMs);
  if (!outputPath || !fs.existsSync(outputPath)) {
    throw new Error(`makaron-cli edit completed but no output image was found. Output: ${stdout || stderr}`);
  }

  const buffer = fs.readFileSync(outputPath);
  return {
    images: [{
      buffer,
      mimeType: mimeForPath(outputPath),
      fileName: path.basename(outputPath),
      metadata: { provider: 'makaron-image', source: 'makaron-cli edit', model, outputPath },
    }],
    model,
    metadata: { provider: 'makaron-image', source: 'makaron-cli edit', model, outputPath },
  };
}

export default definePluginEntry({
  id: 'makaron-image',
  name: 'Makaron Image Bridge',
  description: 'Routes OpenClaw image generation/edit requests to makaron-cli edit.',
  register(api) {
    api.registerImageGenerationProvider({
      id: 'makaron-image',
      aliases: ['makaron'],
      label: 'Makaron Image',
      defaultModel: DEFAULT_MODEL,
      defaultTimeoutMs: 300000,
      models: [...MODELS, 'gpt-image-2'],
      capabilities: {
        generate: { maxCount: 1, supportsSize: false, supportsAspectRatio: false, supportsResolution: false },
        edit: { enabled: true, maxCount: 1, maxInputImages: 1, supportsSize: false, supportsAspectRatio: false, supportsResolution: false },
        geometry: {},
        output: { formats: ['png', 'jpeg', 'webp'], qualities: ['auto', 'high', 'medium', 'low'], backgrounds: ['auto', 'opaque'] },
      },
      isConfigured: () => cfg(api).enabled !== false && hasMakaronAuth(),
      generateImage: (req) => generateViaMakaronCli(req, api),
    });
  },
});
