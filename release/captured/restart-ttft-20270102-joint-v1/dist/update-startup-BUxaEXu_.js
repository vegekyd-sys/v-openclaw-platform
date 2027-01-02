import { t as getTotalPendingReplies } from "./dispatcher-registry-B2AzyUtN.js";
import { R as timestampMsToIsoString, o as asDateTimestampMs } from "./number-coercion-CLj0HTDM.js";
import { t as resolveOpenClawPackageRoot } from "./openclaw-root-CfYY-fyD.js";
import { i as extractErrorCode } from "./error-coercion-CwcmpTBO.js";
import { n as isTruthyEnvValue } from "./env-UY9MQ9LW.js";
import { n as sanitizeTerminalText } from "./safe-text-BGBqp1a4.js";
import { t as gitCommitPrefixesMatch } from "./git-commit-CqBcu-JY.js";
import { t as VERSION } from "./version-CAQhhGAu.js";
import { o as isGatewayExternallySupervised, t as EXTERNAL_SUPERVISOR_UPDATE_REQUIRED_REASON } from "./gateway-supervision-CWUKIQty.js";
import { o as writeConfigMachineState, r as readConfigMachineState } from "./config-machine-state-HqtPitRm.js";
import { a as channelToNpmTag, c as normalizeUpdateChannel, u as resolveEffectiveUpdateChannel } from "./update-channels-BcfztK6k.js";
import { t as formatCliCommand } from "./command-format-C7YfyMTd.js";
import { r as detectRespawnSupervisor } from "./supervisor-markers-ZohDftuu.js";
import { r as runCommandWithTimeout } from "./exec-D7bZ8DC6.js";
import { f as scheduleGatewaySigusr1Restart, o as normalizeGatewayRestartDelayMs, u as resolveGatewayRestartDeferralTimeoutMs } from "./restart-BXbZs7-w.js";
import { n as classifyUpdateOutcome } from "./update-outcome-DbgisgjK.js";
import { r as updateInstallRootsMatch } from "./update-install-root-CxkMS3bC.js";
import { d as readRestartSentinelSnapshot, f as readVerifiedGitUpdateReceipt, g as writeRestartSentinelIfUnchanged } from "./restart-sentinel-grguN742.js";
import { a as isPendingControlPlaneUpdateRestartSentinel, u as buildUpdateRestartSentinelPayload } from "./update-control-plane-sentinel-ChZDEXti.js";
import { r as devUpdateTargetFromGitTarget } from "./update-dev-target-DKUkkaZJ.js";
import { a as formatManagedServiceUpdateCommand, n as cancelManagedServiceUpdateHandoff, s as startManagedServiceUpdateHandoff, t as buildManagedServiceHandoffUnavailableMessage } from "./update-managed-service-handoff-BuTblYRD.js";
import { t as createGatewayActiveWorkSnapshot } from "./gateway-active-work-DoISxXUF.js";
import { r as checkTelemetryUpdate } from "./telemetry-Byc-uIUG.js";
import { n as compareSemverStrings, o as resolveNpmChannelTag, t as checkUpdateStatus } from "./update-check-C-A3R5gj.js";
import { n as runGatewayUpdatePreflight } from "./update-runner-B2mrM9d6.js";
import { n as refreshRemoteModelCatalog, t as REMOTE_MODEL_CATALOG_TTL_MS } from "./remote-refresh-ICG56Q5O.js";
import { createHash, randomUUID } from "node:crypto";
//#region src/infra/update-campaign.ts
const CAMPAIGN_FORCE_DELAY_MS = 9e5;
const CAMPAIGN_COUNTDOWN_MS = 6e4;
const CAMPAIGN_HOLD_MS = 36e5;
const CAMPAIGN_POLL_MS = 5e3;
function sameTarget(a, b) {
	if (a.kind !== b.kind) return false;
	if (a.kind === "package" && b.kind === "package") return a.version === b.version;
	return a.kind === "git" && b.kind === "git" && a.upstreamRef === b.upstreamRef && a.upstreamSha === b.upstreamSha && a.commitsBehind === b.commitsBehind;
}
/** Owns the single in-memory automatic-update campaign for this process. */
var UpdateCampaignController = class {
	constructor(dependencies = {
		now: () => Date.now(),
		setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
		clearTimer: (timer) => clearTimeout(timer),
		createId: randomUUID
	}) {
		this.dependencies = dependencies;
		this.held = false;
	}
	getState() {
		return this.campaign;
	}
	reconcileTarget(target) {
		if (this.campaign?.state === "applying") return false;
		if (this.target && !sameTarget(this.target, target)) this.clear();
		return true;
	}
	announce(announcement) {
		if (!this.reconcileTarget(announcement.target)) return;
		if (this.target && this.campaign && sameTarget(this.target, announcement.target)) {
			this.announcement = announcement;
			this.reconcile();
			return;
		}
		this.cancelTimer();
		this.held = false;
		this.target = announcement.target;
		this.announcement = announcement;
		const now = this.dependencies.now();
		this.campaign = {
			id: this.dependencies.createId(),
			state: "waiting-for-idle",
			announcedAtMs: now,
			forceAtMs: now + CAMPAIGN_FORCE_DELAY_MS,
			updatedAtMs: now
		};
		announcement.onChange(this.campaign);
		this.reconcile();
	}
	clear() {
		const onChange = this.announcement?.onChange;
		const hadCampaign = this.campaign !== void 0;
		this.reset();
		if (hadCampaign) onChange?.(void 0);
	}
	adopt(expectedTarget) {
		const campaign = this.campaign;
		const target = this.target;
		if (!campaign || !target) return { status: "absent" };
		if (campaign.state === "applying") return { status: "applying" };
		if (expectedTarget && (target.kind !== "git" || target.upstreamRef !== expectedTarget.upstreamRef || target.upstreamSha !== expectedTarget.upstreamSha)) return { status: "mismatch" };
		this.beginApplying(false, false);
		return {
			status: "adopted",
			campaignId: campaign.id,
			target: { ...target }
		};
	}
	hold(durationMs = CAMPAIGN_HOLD_MS) {
		const campaign = this.campaign;
		if (!campaign || campaign.state === "applying" || this.held) return false;
		this.cancelTimer();
		this.held = true;
		const now = this.dependencies.now();
		const holdUntilMs = now + durationMs;
		this.transition({
			id: campaign.id,
			state: "waiting-for-idle",
			announcedAtMs: campaign.announcedAtMs,
			holdUntilMs,
			forceAtMs: holdUntilMs + CAMPAIGN_FORCE_DELAY_MS,
			updatedAtMs: now
		});
		this.scheduleNext();
		return true;
	}
	resetForTest() {
		this.reset();
	}
	reset() {
		this.cancelTimer();
		this.campaign = void 0;
		this.target = void 0;
		this.announcement = void 0;
		this.held = false;
	}
	reconcile() {
		const campaign = this.campaign;
		const announcement = this.announcement;
		if (!campaign || !announcement || campaign.state === "applying") return;
		this.cancelTimer();
		const now = this.dependencies.now();
		if (campaign.holdUntilMs !== void 0 && now < campaign.holdUntilMs) {
			this.scheduleNext();
			return;
		}
		if (now >= campaign.forceAtMs) {
			this.beginApplying(true, true);
			return;
		}
		if (campaign.state === "waiting-for-idle") {
			let idle = false;
			try {
				idle = createGatewayActiveWorkSnapshot(announcement.inspect, { ignoreTerminalSessions: true }).idle;
			} catch {}
			if (!idle) {
				this.scheduleNext();
				return;
			}
			this.transition({
				id: campaign.id,
				state: "countdown",
				announcedAtMs: campaign.announcedAtMs,
				applyAtMs: now + CAMPAIGN_COUNTDOWN_MS,
				...campaign.holdUntilMs === void 0 ? {} : { holdUntilMs: campaign.holdUntilMs },
				forceAtMs: campaign.forceAtMs,
				updatedAtMs: now
			});
			this.scheduleNext();
			return;
		}
		if (campaign.applyAtMs !== void 0 && now >= campaign.applyAtMs) {
			this.beginApplying(false, true);
			return;
		}
		this.scheduleNext();
	}
	transition(next) {
		const current = this.campaign;
		if (current?.state === next.state && current.applyAtMs === next.applyAtMs && current.holdUntilMs === next.holdUntilMs && current.forceAtMs === next.forceAtMs) return;
		this.campaign = next;
		this.announcement?.onChange(next);
	}
	beginApplying(forced, runApply) {
		const campaign = this.campaign;
		const announcement = this.announcement;
		if (!campaign || !announcement) return;
		this.cancelTimer();
		const now = this.dependencies.now();
		this.transition({
			id: campaign.id,
			state: "applying",
			announcedAtMs: campaign.announcedAtMs,
			...campaign.holdUntilMs === void 0 ? {} : { holdUntilMs: campaign.holdUntilMs },
			forceAtMs: campaign.forceAtMs,
			updatedAtMs: now
		});
		if (runApply) announcement.apply({ forced }).then((outcome) => {
			if (outcome === "failed" && this.campaign?.id === campaign.id) this.clear();
		}, () => {
			if (this.campaign?.id === campaign.id) this.clear();
		});
	}
	scheduleNext() {
		const campaign = this.campaign;
		if (!campaign || campaign.state === "applying") return;
		const now = this.dependencies.now();
		const holdBoundaryMs = campaign.holdUntilMs !== void 0 && campaign.holdUntilMs > now ? campaign.holdUntilMs : Number.POSITIVE_INFINITY;
		const nextBoundaryMs = Math.min(campaign.forceAtMs, campaign.applyAtMs ?? Number.POSITIVE_INFINITY, holdBoundaryMs);
		const delayMs = Math.max(0, Math.min(CAMPAIGN_POLL_MS, nextBoundaryMs - now));
		this.timer = this.dependencies.setTimer(() => this.reconcile(), delayMs);
		this.timer.unref?.();
	}
	cancelTimer() {
		if (this.timer === void 0) return;
		this.dependencies.clearTimer(this.timer);
		this.timer = void 0;
	}
};
const gatewayUpdateCampaign = new UpdateCampaignController();
//#endregion
//#region src/infra/update-startup.ts
let updateAvailableCache = null;
let updateScheduleCache = null;
let installStatusInitialization = null;
let updateCheckLifecycle;
function getUpdateAvailable() {
	return updateAvailableCache;
}
function getUpdateSchedule() {
	return updateScheduleCache;
}
async function getUpdateEffectiveChannel() {
	const { status } = await initializeGatewayUpdateStatus();
	return resolveEffectiveUpdateChannel({
		currentVersion: VERSION,
		installKind: status.installKind,
		git: status.git
	}).channel;
}
const UPDATE_CHECK_STATE_KEY = "update.checkState";
const UPDATE_CHECK_INTERVAL_MS = 864e5;
const ONE_HOUR_MS = 36e5;
const AUTO_UPDATE_COMMAND_TIMEOUT_MS = 27e5;
const AUTO_STABLE_DELAY_HOURS_DEFAULT = 6;
const AUTO_STABLE_JITTER_HOURS_DEFAULT = 12;
const AUTO_BETA_CHECK_INTERVAL_HOURS_DEFAULT = 1;
const DEV_COMMIT_LIMIT = 5;
const DEV_COMMIT_SUBJECT_MAX_LENGTH = 120;
const DEV_COMMIT_LOG_MAX_OUTPUT_BYTES = 8192;
function shouldSkipCheck(allowInTests) {
	return !allowInTests && Boolean(process.env.VITEST || false);
}
function resolveAutoUpdatePolicy(cfg) {
	const auto = cfg.update?.auto;
	return {
		enabled: Boolean(auto?.enabled),
		stableDelayHours: AUTO_STABLE_DELAY_HOURS_DEFAULT,
		stableJitterHours: AUTO_STABLE_JITTER_HOURS_DEFAULT,
		betaCheckIntervalHours: AUTO_BETA_CHECK_INTERVAL_HOURS_DEFAULT
	};
}
function resolveCheckIntervalMs(cfg, installKind) {
	const channel = normalizeUpdateChannel(cfg.update?.channel) ?? "stable";
	const auto = resolveAutoUpdatePolicy(cfg);
	if (!auto.enabled) return UPDATE_CHECK_INTERVAL_MS;
	if (channel === "beta") return Math.max(ONE_HOUR_MS / 4, Math.floor(auto.betaCheckIntervalHours * ONE_HOUR_MS));
	if (channel === "stable") return ONE_HOUR_MS;
	if (channel === "dev" && installKind === "git") return ONE_HOUR_MS;
	return UPDATE_CHECK_INTERVAL_MS;
}
function readState() {
	return readConfigMachineState(UPDATE_CHECK_STATE_KEY) ?? {};
}
function writeState(state) {
	writeConfigMachineState(UPDATE_CHECK_STATE_KEY, state);
}
function sameUpdateAvailable(a, b) {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.currentVersion === b.currentVersion && a.latestVersion === b.latestVersion && a.channel === b.channel && a.currentSha === b.currentSha && a.upstreamRef === b.upstreamRef && a.upstreamSha === b.upstreamSha && a.commitsBehind === b.commitsBehind && JSON.stringify(a.commits) === JSON.stringify(b.commits);
}
function sameUpdateSchedule(a, b) {
	return JSON.stringify(a) === JSON.stringify(b);
}
function setUpdateScheduleCache(params) {
	if (sameUpdateSchedule(updateScheduleCache, params.next)) return;
	updateScheduleCache = params.next;
	params.onUpdateScheduleChange?.(params.next);
}
function withoutCampaign(schedule) {
	const { campaign: _campaign, ...rest } = schedule;
	return rest;
}
function withoutTarget(schedule) {
	const { target: _target, campaign: _campaign, ...rest } = schedule;
	return rest;
}
function setUpdateAvailableCache(params) {
	if (sameUpdateAvailable(updateAvailableCache, params.next)) return;
	updateAvailableCache = params.next;
	params.onUpdateAvailableChange?.(params.next);
}
function isPersistedAvailabilityForChannel(params) {
	if (params.state.lastCheckedChannel !== params.channel) return false;
	const tag = params.state.lastAvailableTag?.trim();
	if (params.channel === "stable") return !tag || tag === "latest";
	if (params.channel === "beta") return tag === "beta" || tag === "latest";
	return tag === params.channel;
}
function resolvePersistedUpdateAvailable(state, channel) {
	const latestVersion = state.lastAvailableVersion?.trim();
	if (!latestVersion || !isPersistedAvailabilityForChannel({
		state,
		channel
	})) return null;
	const cmp = compareSemverStrings(VERSION, latestVersion);
	if (cmp == null || cmp >= 0) return null;
	const persistedTag = state.lastAvailableTag?.trim() || channelToNpmTag(channel);
	return {
		currentVersion: VERSION,
		latestVersion,
		channel: persistedTag
	};
}
function clearAvailabilityState(nextState) {
	delete nextState.lastAvailableVersion;
	delete nextState.lastAvailableTag;
}
function resolveStableJitterMs(params) {
	if (params.jitterWindowMs <= 0) return 0;
	return createHash("sha256").update(`${params.installId}:${params.version}:${params.tag}`).digest().readUInt32BE(0) % (Math.floor(params.jitterWindowMs) + 1);
}
function resolveUpdateCheckNowMs(valueMs) {
	return asDateTimestampMs(valueMs) ?? asDateTimestampMs(Date.now()) ?? 0;
}
function resolveUpdateCheckTimestamp(valueMs) {
	return timestampMsToIsoString(valueMs) ?? timestampMsToIsoString(resolveUpdateCheckNowMs(Date.now())) ?? (/* @__PURE__ */ new Date()).toISOString();
}
function resolveStableAutoApplyAtMs(params) {
	if (!params.nextState.autoInstallId) params.nextState.autoInstallId = params.state.autoInstallId?.trim() || randomUUID();
	const installId = params.nextState.autoInstallId;
	if (!(params.state.autoFirstSeenVersion === params.version && params.state.autoFirstSeenTag === params.tag)) {
		params.nextState.autoFirstSeenVersion = params.version;
		params.nextState.autoFirstSeenTag = params.tag;
		params.nextState.autoFirstSeenAt = resolveUpdateCheckTimestamp(params.nowMs);
	} else {
		params.nextState.autoFirstSeenVersion = params.state.autoFirstSeenVersion;
		params.nextState.autoFirstSeenTag = params.state.autoFirstSeenTag;
		params.nextState.autoFirstSeenAt = params.state.autoFirstSeenAt;
	}
	const parsedFirstSeenMs = params.nextState.autoFirstSeenAt ? Date.parse(params.nextState.autoFirstSeenAt) : params.nowMs;
	const firstSeenMs = Number.isFinite(parsedFirstSeenMs) ? parsedFirstSeenMs : params.nowMs;
	const baseDelayMs = Math.max(0, params.stableDelayHours) * ONE_HOUR_MS;
	const jitterWindowMs = Math.max(0, params.stableJitterHours) * ONE_HOUR_MS;
	const jitterMs = resolveStableJitterMs({
		installId,
		version: params.version,
		tag: params.tag,
		jitterWindowMs
	});
	return firstSeenMs + baseDelayMs + jitterMs;
}
async function runAutoUpdateCommand(params, log) {
	const startedAt = Date.now();
	const command = formatManagedServiceUpdateCommand({
		channel: params.channel,
		...params.packageTargetVersion ? { tag: params.packageTargetVersion } : {},
		timeoutMs: params.timeoutMs
	});
	const failure = (reason, message, status = "error") => ({
		status: "failed",
		result: {
			status,
			mode: params.mode,
			root: params.root,
			reason,
			before: { version: VERSION },
			steps: [],
			durationMs: Date.now() - startedAt
		},
		message
	});
	if (isGatewayExternallySupervised()) return failure(EXTERNAL_SUPERVISOR_UPDATE_REQUIRED_REASON, "Use the external supervisor's update workflow to stop, update, and restart the Gateway.", "skipped");
	const supervisor = detectRespawnSupervisor(process.env, process.platform, { includeLinuxOpenClawGatewayServiceMarker: true });
	if (!supervisor) return failure("managed-service-handoff-unavailable", buildManagedServiceHandoffUnavailableMessage(command), "skipped");
	try {
		params.signal?.throwIfAborted();
		if (params.devTarget) {
			const result = await runGatewayUpdatePreflight(params.root, params.timeoutMs, params.devTarget);
			params.signal?.throwIfAborted();
			if (result) return {
				status: "failed",
				result,
				message: `Automatic update preflight failed. Run \`${command}\` from a shell to inspect and retry.`
			};
		}
		if (!params.root?.trim()) throw new Error("managed auto-update install root is unavailable");
		const restartDelayMs = normalizeGatewayRestartDelayMs(supervisor === "systemd" ? void 0 : 0);
		const handoffId = randomUUID();
		const started = await startManagedServiceUpdateHandoff({
			root: params.root,
			timeoutMs: params.timeoutMs,
			restartDrainTimeoutMs: resolveGatewayRestartDeferralTimeoutMs(params.restartDrainTimeoutMs) ?? resolveGatewayRestartDeferralTimeoutMs(),
			channel: params.channel,
			...params.packageTargetVersion ? { tag: params.packageTargetVersion } : {},
			restartDelayMs,
			supervisor,
			handoffId,
			...params.devTarget ? { devTarget: params.devTarget } : {},
			meta: {
				handoffId,
				note: "background auto-update"
			}
		});
		if (started.status === "started") {
			const successorOwner = {
				kind: "managed-update-handoff",
				handoffId: started.handoffId,
				installRoot: started.installRoot
			};
			if (params.signal?.aborted) {
				const cancelled = await cancelManagedServiceUpdateHandoff(successorOwner);
				if (cancelled !== "restored-in-process") log.info("stopped auto-update handoff cancellation could not be verified", {
					result: cancelled,
					command: started.command,
					logPath: started.logPath
				});
				params.signal.throwIfAborted();
			}
			scheduleGatewaySigusr1Restart({
				delayMs: restartDelayMs,
				reason: "update.auto",
				successorOwner,
				skipCooldown: true,
				skipDeferral: true
			});
		}
		return {
			status: "handoff",
			command: started.command,
			logPath: started.logPath
		};
	} catch (err) {
		log.info("automatic update handoff failed", { error: String(err) });
		const code = extractErrorCode(err);
		return failure("managed-service-handoff-failed", `Automatic update handoff failed${code ? ` (${code})` : ""}. Inspect the Gateway log, then run \`${command}\` from a shell to retry.`);
	}
}
function clearAutoState(nextState) {
	delete nextState.autoFirstSeenVersion;
	delete nextState.autoFirstSeenTag;
	delete nextState.autoFirstSeenAt;
}
async function resolveStartupInstallStatus(fetchRemoteGit) {
	const [root, installReceipt] = await Promise.all([resolveOpenClawPackageRoot({
		moduleUrl: import.meta.url,
		argv1: process.argv[1],
		cwd: process.cwd()
	}), readVerifiedGitUpdateReceipt()]);
	const gitUpstreamFallback = installReceipt?.upstreamRef && root && updateInstallRootsMatch(root, installReceipt.root) ? {
		currentSha: installReceipt.sha,
		upstreamRef: installReceipt.upstreamRef
	} : void 0;
	return {
		root,
		status: await checkUpdateStatus({
			root,
			...fetchRemoteGit ? {} : { timeoutMs: 2500 },
			fetchGit: fetchRemoteGit,
			includeRegistry: false,
			...fetchRemoteGit ? { useDetachedDevUpstream: true } : {},
			...gitUpstreamFallback ? { gitUpstreamFallback } : {}
		}),
		installReceipt
	};
}
/** Caches only the fast local install probe; remote Git refresh remains post-ready. */
function initializeGatewayUpdateStatus() {
	if (installStatusInitialization) return installStatusInitialization;
	const initialization = resolveStartupInstallStatus(false);
	installStatusInitialization = initialization;
	initialization.catch(() => {
		if (installStatusInitialization === initialization) installStatusInitialization = null;
	});
	return initialization;
}
function resolveGitInstalledAtMs(git, installReceipt, root) {
	return installReceipt && root !== null && updateInstallRootsMatch(root, installReceipt.root) && git.sha && gitCommitPrefixesMatch(installReceipt.sha, git.sha) ? installReceipt.installedAtMs : void 0;
}
function resolveGitScheduleStatus(update, installReceipt, root) {
	if (update.installKind !== "git") return;
	const git = update.git;
	const installedAtMs = git ? resolveGitInstalledAtMs(git, installReceipt, root) : void 0;
	const metadata = git ? {
		...git.sha ? { currentSha: git.sha } : {},
		...typeof git.commitAtMs === "number" ? { commitAtMs: git.commitAtMs } : {},
		...installedAtMs === void 0 ? {} : { installedAtMs }
	} : {};
	if (!git || git.error || !git.sha) return {
		...metadata,
		status: "unavailable",
		reason: "git-unavailable"
	};
	if (git.fetchOk !== true) return {
		...metadata,
		status: "unavailable",
		reason: "fetch-failed"
	};
	if (!git.upstream) return {
		...metadata,
		status: "unavailable",
		reason: "no-upstream"
	};
	if (!git.upstreamSha) return {
		...metadata,
		status: "unavailable",
		reason: "no-upstream-sha"
	};
	if (git.ahead === null || git.behind === null) return {
		...metadata,
		status: "unavailable",
		reason: "comparison-failed"
	};
	if (git.ahead > 0 && git.behind > 0) return {
		...metadata,
		status: "diverged",
		commitsAhead: git.ahead,
		commitsBehind: git.behind
	};
	if (git.behind > 0) return {
		...metadata,
		status: "behind",
		commitsBehind: git.behind
	};
	if (git.ahead > 0) return {
		...metadata,
		status: "ahead",
		commitsAhead: git.ahead
	};
	return {
		...metadata,
		status: "current"
	};
}
function withInstallStatus(schedule, update, includeGitStatus, installReceipt, root) {
	const git = includeGitStatus ? resolveGitScheduleStatus(update, installReceipt, root) : void 0;
	return {
		...schedule,
		install: {
			kind: update.installKind,
			...git ? { git } : {}
		}
	};
}
/** Refreshes the read-only Dev checkout comparison used by update.status. */
async function refreshGatewayUpdateStatus(cfg) {
	const lifecycle = updateCheckLifecycle;
	const scheduleAtStart = updateScheduleCache;
	const channel = normalizeUpdateChannel(cfg.update?.channel) ?? await getUpdateEffectiveChannel();
	const isCurrent = () => lifecycle === updateCheckLifecycle && !lifecycle?.signal.aborted && (updateScheduleCache === scheduleAtStart || updateScheduleCache?.channel === channel);
	if (channel !== "dev" || !isCurrent()) return;
	const { root, status, installReceipt } = await resolveStartupInstallStatus(true);
	if (!isCurrent()) return;
	setUpdateScheduleCache({ next: withInstallStatus(updateScheduleCache?.channel === channel ? updateScheduleCache : {
		channel,
		autoEnabled: Boolean(cfg.update?.auto?.enabled)
	}, status, true, installReceipt, root) });
}
async function resolveDevGitCommits(params) {
	const result = await runCommandWithTimeout([
		"git",
		"-C",
		params.root,
		"log",
		"--format=%h%x09%s",
		`--max-count=${DEV_COMMIT_LIMIT}`,
		`${params.currentSha}..${params.upstreamSha}`
	], {
		timeoutMs: 2500,
		maxOutputBytes: {
			stdout: DEV_COMMIT_LOG_MAX_OUTPUT_BYTES,
			stderr: 1024
		}
	}).catch(() => null);
	if (!result || result.code !== 0 || result.termination !== "exit") return [];
	return result.stdout.split("\n").flatMap((line) => {
		const separator = line.indexOf("	");
		const sha = separator < 0 ? "" : line.slice(0, separator).trim();
		if (!sha) return [];
		return [{
			sha,
			subject: line.slice(separator + 1).trim().slice(0, DEV_COMMIT_SUBJECT_MAX_LENGTH)
		}];
	}).slice(0, DEV_COMMIT_LIMIT);
}
async function runCampaignUpdate(params) {
	const campaignId = params.campaign.getState()?.id;
	const isCurrent = () => campaignId !== void 0 && !params.signal?.aborted && params.campaign.getState()?.id === campaignId;
	if (!isCurrent()) return "failed";
	const { runUpdateFailureTriage } = await import("./update-triage-Cg5qhlnq.js");
	const { sentinel, revision } = await readRestartSentinelSnapshot();
	if (!isCurrent()) return "failed";
	const attemptAt = resolveUpdateCheckNowMs(Date.now());
	const attemptState = readState();
	attemptState.autoLastAttemptVersion = params.version;
	attemptState.autoLastAttemptAt = resolveUpdateCheckTimestamp(attemptAt);
	writeState(attemptState);
	const outcome = await params.runAuto({
		channel: params.channel,
		mode: params.mode,
		timeoutMs: AUTO_UPDATE_COMMAND_TIMEOUT_MS,
		restartDrainTimeoutMs: resolveGatewayRestartDeferralTimeoutMs(),
		...params.root ? { root: params.root } : {},
		...params.channel === "dev" ? {} : { packageTargetVersion: params.version },
		...params.devTarget ? { devTarget: params.devTarget } : {},
		...params.signal ? { signal: params.signal } : {}
	});
	if (!isCurrent()) return "failed";
	if (outcome.status === "handoff") {
		params.log.info("auto-update handoff started", {
			channel: params.channel,
			version: params.version,
			tag: params.tag,
			forced: params.forced,
			...outcome.command ? { command: outcome.command } : {},
			...outcome.logPath ? { logPath: outcome.logPath } : {}
		});
		return "handoff";
	}
	let triageHint;
	if (classifyUpdateOutcome(outcome.result) === "failed") {
		const triage = await runUpdateFailureTriage({
			failure: {
				result: outcome.result,
				error: outcome.message
			},
			target: {
				root: params.root,
				env: process.env
			},
			mode: "json",
			runtime: {
				log: (message) => params.log.info(message),
				error: (message) => params.log.info(message)
			},
			signal: params.signal,
			isCurrent
		});
		if (triage.status !== "cancelled") triageHint = triage.hint;
	}
	if (!isCurrent()) return "failed";
	if (!sentinel || !isPendingControlPlaneUpdateRestartSentinel(sentinel.payload)) await writeRestartSentinelIfUnchanged({
		payload: {
			...buildUpdateRestartSentinelPayload({
				result: outcome.result,
				meta: {
					root: params.root,
					note: outcome.message
				}
			}),
			...triageHint ? { doctorHint: triageHint } : {}
		},
		expectedRevision: revision,
		isCurrent
	});
	params.log.info("auto-update attempt failed", {
		channel: params.channel,
		version: params.version,
		tag: params.tag,
		forced: params.forced,
		reason: outcome.result.reason,
		message: outcome.message,
		...triageHint ? { triage: triageHint } : {}
	});
	return "failed";
}
async function runGatewayUpdateCheck(params) {
	params.signal?.throwIfAborted();
	if (shouldSkipCheck(Boolean(params.allowInTests))) return;
	if (params.isNixMode) return;
	const configChannel = normalizeUpdateChannel(params.cfg.update?.channel);
	const updateCampaign = params.updateCampaign ?? gatewayUpdateCampaign;
	const runAuto = params.runAutoUpdate ?? ((runParams) => runAutoUpdateCommand(runParams, params.log));
	const auto = resolveAutoUpdatePolicy(params.cfg);
	const autoDisabledByEnv = isTruthyEnvValue(process.env.OPENCLAW_NO_AUTO_UPDATE);
	if (params.cfg.update?.checkOnStart === false || autoDisabledByEnv) {
		updateCampaign.clear();
		setUpdateAvailableCache({
			next: null,
			onUpdateAvailableChange: params.onUpdateAvailableChange
		});
		const channel = configChannel ?? updateScheduleCache?.channel ?? "stable";
		setUpdateScheduleCache({
			next: withoutTarget({
				...updateScheduleCache?.channel === channel ? updateScheduleCache : {
					channel,
					autoEnabled: false
				},
				autoEnabled: false
			}),
			onUpdateScheduleChange: params.onUpdateScheduleChange
		});
		return;
	}
	const autoDisabledByExternalSupervisor = isGatewayExternallySupervised();
	const initializedInstallStatus = await initializeGatewayUpdateStatus();
	params.signal?.throwIfAborted();
	const potentialChannel = resolveEffectiveUpdateChannel({
		configChannel,
		currentVersion: VERSION,
		installKind: initializedInstallStatus.status.installKind,
		git: initializedInstallStatus.status.git
	}).channel;
	let installStatus = initializedInstallStatus;
	if (potentialChannel === "dev" && installStatus.status.installKind === "git") {
		installStatus = await resolveStartupInstallStatus(true);
		params.signal?.throwIfAborted();
	}
	const configuredChannel = resolveEffectiveUpdateChannel({
		configChannel,
		currentVersion: VERSION,
		installKind: installStatus.status.installKind,
		git: installStatus.status.git
	}).channel;
	const autoDesired = (configuredChannel === "stable" || configuredChannel === "beta" || configuredChannel === "dev") && auto.enabled && !autoDisabledByExternalSupervisor;
	if (updateCampaign.getState()?.state === "applying") return;
	if (updateScheduleCache !== null && updateScheduleCache.channel !== configuredChannel) updateCampaign.clear();
	const priorSchedule = updateScheduleCache?.channel === configuredChannel ? updateScheduleCache : null;
	const initialSchedule = priorSchedule ? {
		...priorSchedule,
		autoEnabled: auto.enabled
	} : {
		channel: configuredChannel,
		autoEnabled: auto.enabled
	};
	setUpdateScheduleCache({
		next: autoDesired ? initialSchedule : withoutCampaign(initialSchedule),
		onUpdateScheduleChange: params.onUpdateScheduleChange
	});
	if (!autoDesired) updateCampaign.clear();
	const onCampaignChange = (campaign) => {
		const current = updateScheduleCache;
		if (!current || current.channel !== configuredChannel) return;
		const target = current.target?.kind === "package" ? current.target.version : current.target?.kind === "git" ? {
			upstreamSha: current.target.upstreamSha,
			commitsBehind: current.target.commitsBehind
		} : void 0;
		if (campaign) params.log.info(`update campaign ${campaign.state}`, {
			campaignId: campaign.id,
			state: campaign.state,
			channel: configuredChannel,
			...target === void 0 ? {} : { target },
			...campaign.applyAtMs === void 0 ? {} : { applyAtMs: campaign.applyAtMs },
			...campaign.holdUntilMs === void 0 ? {} : { holdUntilMs: campaign.holdUntilMs },
			forceAtMs: campaign.forceAtMs
		});
		else params.log.info("update campaign ended", {
			...current.campaign?.id ? { campaignId: current.campaign.id } : {},
			channel: configuredChannel,
			...target === void 0 ? {} : { target }
		});
		setUpdateScheduleCache({
			next: campaign ? {
				...current,
				campaign
			} : withoutCampaign(current),
			onUpdateScheduleChange: params.onUpdateScheduleChange
		});
	};
	if (configuredChannel === "extended-stable" || configuredChannel === "dev") setUpdateScheduleCache({
		next: withInstallStatus(updateScheduleCache ?? initialSchedule, installStatus.status, configuredChannel === "dev", installStatus.installReceipt, installStatus.root),
		onUpdateScheduleChange: params.onUpdateScheduleChange
	});
	if (configuredChannel === "extended-stable") {
		if (installStatus.status.installKind !== "package") {
			updateCampaign.clear();
			setUpdateAvailableCache({
				next: null,
				onUpdateAvailableChange: params.onUpdateAvailableChange
			});
			setUpdateScheduleCache({
				next: withoutTarget(updateScheduleCache ?? initialSchedule),
				onUpdateScheduleChange: params.onUpdateScheduleChange
			});
			return;
		}
	}
	const isDevGit = configuredChannel === "dev" && installStatus?.status.installKind === "git";
	const shouldRunAutoUpdate = autoDesired && (configuredChannel === "stable" || configuredChannel === "beta" || isDevGit);
	if (!shouldRunAutoUpdate) updateCampaign.clear();
	const telemetryUpdate = await checkTelemetryUpdate(params.cfg, { surface: "gateway" });
	params.signal?.throwIfAborted();
	const state = readState();
	const rawNow = Date.now();
	const now = resolveUpdateCheckNowMs(rawNow);
	const rawNowIsValid = asDateTimestampMs(rawNow) !== void 0;
	const lastCheckedAt = state.lastCheckedAt ? Date.parse(state.lastCheckedAt) : null;
	const persistedAvailable = isDevGit ? null : resolvePersistedUpdateAvailable(state, configuredChannel);
	const cacheMatchesChannel = state.lastCheckedChannel === configuredChannel;
	const shouldBypassSharedThrottle = isDevGit || !cacheMatchesChannel;
	setUpdateAvailableCache({
		next: persistedAvailable,
		onUpdateAvailableChange: params.onUpdateAvailableChange
	});
	if (persistedAvailable) setUpdateScheduleCache({
		next: {
			...updateScheduleCache ?? initialSchedule,
			target: {
				kind: "package",
				version: persistedAvailable.latestVersion
			}
		},
		onUpdateScheduleChange: params.onUpdateScheduleChange
	});
	const checkIntervalMs = shouldRunAutoUpdate ? resolveCheckIntervalMs(params.cfg, installStatus?.status.installKind) : UPDATE_CHECK_INTERVAL_MS;
	if (!shouldBypassSharedThrottle && rawNowIsValid && lastCheckedAt && Number.isFinite(lastCheckedAt)) {
		if (now - lastCheckedAt < checkIntervalMs) return;
	}
	const { root, status, installReceipt } = installStatus;
	setUpdateScheduleCache({
		next: withInstallStatus(updateScheduleCache ?? initialSchedule, status, isDevGit, installReceipt, root),
		onUpdateScheduleChange: params.onUpdateScheduleChange
	});
	const nextState = {
		...state,
		lastCheckedAt: resolveUpdateCheckTimestamp(now),
		lastCheckedChannel: configuredChannel
	};
	if (!cacheMatchesChannel) clearAvailabilityState(nextState);
	if (isDevGit) {
		clearAvailabilityState(nextState);
		clearAutoState(nextState);
		const git = status.git;
		if (typeof git?.behind !== "number" || git.behind <= 0 || !git.sha || !git.upstream || !git.upstreamSha) {
			updateCampaign.clear();
			setUpdateAvailableCache({
				next: null,
				onUpdateAvailableChange: params.onUpdateAvailableChange
			});
			setUpdateScheduleCache({
				next: withoutTarget(updateScheduleCache ?? initialSchedule),
				onUpdateScheduleChange: params.onUpdateScheduleChange
			});
			writeState(nextState);
			return;
		}
		const currentSha = git.sha;
		const upstreamRef = git.upstream;
		const upstreamSha = git.upstreamSha;
		const commitsBehind = git.behind;
		const commits = await resolveDevGitCommits({
			root: git.root,
			currentSha,
			upstreamSha
		});
		params.signal?.throwIfAborted();
		const target = {
			kind: "git",
			upstreamRef,
			upstreamSha,
			commitsBehind
		};
		if (!updateCampaign.reconcileTarget(target)) return;
		setUpdateAvailableCache({
			next: {
				currentVersion: VERSION,
				latestVersion: VERSION,
				channel: "dev",
				currentSha,
				upstreamRef,
				upstreamSha,
				commitsBehind,
				commits
			},
			onUpdateAvailableChange: params.onUpdateAvailableChange
		});
		setUpdateScheduleCache({
			next: {
				...updateScheduleCache ?? initialSchedule,
				target
			},
			onUpdateScheduleChange: params.onUpdateScheduleChange
		});
		if (auto.enabled && autoDisabledByExternalSupervisor) params.log.info("auto-update delegated to external supervisor", {
			version: upstreamSha,
			tag: "dev",
			reason: EXTERNAL_SUPERVISOR_UPDATE_REQUIRED_REASON
		});
		const hasTrackedDevUpstream = (git.branch === "main" || git.branch === "HEAD") && git.upstreamSource === "tracking";
		const hasReceiptBackedDetachedHead = git.branch === "HEAD" && git.upstreamSource === "receipt";
		const canRunTrackedDevCampaign = (hasTrackedDevUpstream || hasReceiptBackedDetachedHead) && git.ahead === 0;
		if (shouldRunAutoUpdate && canRunTrackedDevCampaign) {
			const lastAttemptAt = state.autoLastAttemptAt ? Date.parse(state.autoLastAttemptAt) : null;
			if (!(lastAttemptAt != null && Number.isFinite(lastAttemptAt) && now - lastAttemptAt < ONE_HOUR_MS)) updateCampaign.announce({
				target,
				inspect: params.activeWorkInspectors,
				onChange: onCampaignChange,
				apply: async ({ forced }) => await runCampaignUpdate({
					channel: "dev",
					mode: "git",
					version: upstreamSha,
					tag: "dev",
					forced,
					root: root ?? status.root ?? void 0,
					devTarget: devUpdateTargetFromGitTarget(target),
					log: params.log,
					runAuto,
					campaign: updateCampaign,
					signal: params.signal
				})
			});
		} else updateCampaign.clear();
		writeState(nextState);
		return;
	}
	if (status.installKind !== "package") {
		clearAvailabilityState(nextState);
		clearAutoState(nextState);
		setUpdateAvailableCache({
			next: null,
			onUpdateAvailableChange: params.onUpdateAvailableChange
		});
		updateCampaign.clear();
		setUpdateScheduleCache({
			next: withoutTarget(updateScheduleCache ?? initialSchedule),
			onUpdateScheduleChange: params.onUpdateScheduleChange
		});
		writeState(nextState);
		return;
	}
	const channel = configuredChannel;
	const resolved = shouldRunAutoUpdate || channel !== "stable" ? await resolveNpmChannelTag({
		channel,
		timeoutMs: 2500
	}) : {
		tag: "latest",
		version: telemetryUpdate?.version ?? null
	};
	params.signal?.throwIfAborted();
	const tag = resolved.tag;
	if (!resolved.version) {
		if (channel === "extended-stable") {
			clearAvailabilityState(nextState);
			setUpdateAvailableCache({
				next: null,
				onUpdateAvailableChange: params.onUpdateAvailableChange
			});
			updateCampaign.clear();
			setUpdateScheduleCache({
				next: withoutTarget(updateScheduleCache ?? initialSchedule),
				onUpdateScheduleChange: params.onUpdateScheduleChange
			});
		}
		writeState(nextState);
		return;
	}
	const resolvedVersion = resolved.version;
	const cmp = compareSemverStrings(VERSION, resolvedVersion);
	if (cmp != null && cmp < 0) {
		const nextAvailable = {
			currentVersion: VERSION,
			latestVersion: resolved.version,
			channel: tag
		};
		const target = {
			kind: "package",
			version: resolved.version
		};
		if (!updateCampaign.reconcileTarget(target)) return;
		setUpdateScheduleCache({
			next: {
				...updateScheduleCache ?? initialSchedule,
				target
			},
			onUpdateScheduleChange: params.onUpdateScheduleChange
		});
		setUpdateAvailableCache({
			next: nextAvailable,
			onUpdateAvailableChange: params.onUpdateAvailableChange
		});
		nextState.lastAvailableVersion = resolved.version;
		nextState.lastAvailableTag = tag;
		if (state.lastNotifiedVersion !== resolved.version || state.lastNotifiedTag !== tag) {
			const updateNotice = `update available (${tag}): v${resolved.version} (current v${VERSION}). Run: ${formatCliCommand("openclaw update")}`;
			const note = telemetryUpdate?.note ? sanitizeTerminalText(telemetryUpdate.note).trim().slice(0, 500) : void 0;
			params.log.info(note ? `${updateNotice} Note: ${note}` : updateNotice);
			nextState.lastNotifiedVersion = resolved.version;
			nextState.lastNotifiedTag = tag;
		}
		if (channel !== "extended-stable" && auto.enabled && autoDisabledByExternalSupervisor) params.log.info("auto-update delegated to external supervisor", {
			version: resolved.version,
			tag,
			reason: EXTERNAL_SUPERVISOR_UPDATE_REQUIRED_REASON
		});
		if (shouldRunAutoUpdate && (channel === "stable" || channel === "beta")) {
			const attemptIntervalMs = channel === "beta" ? Math.max(ONE_HOUR_MS / 4, Math.floor(auto.betaCheckIntervalHours * ONE_HOUR_MS)) : ONE_HOUR_MS;
			const lastAttemptAt = state.autoLastAttemptAt ? Date.parse(state.autoLastAttemptAt) : null;
			const recentAttemptForSameVersion = state.autoLastAttemptVersion === resolved.version && lastAttemptAt != null && Number.isFinite(lastAttemptAt) && now - lastAttemptAt < attemptIntervalMs;
			let dueNow = channel === "beta";
			let applyAfterMs = null;
			if (channel === "stable") {
				applyAfterMs = resolveStableAutoApplyAtMs({
					state,
					nextState,
					nowMs: now,
					version: resolved.version,
					tag,
					stableDelayHours: auto.stableDelayHours,
					stableJitterHours: auto.stableJitterHours
				});
				dueNow = now >= applyAfterMs;
			}
			if (!dueNow) params.log.info("auto-update deferred (stable rollout window active)", {
				version: resolved.version,
				tag,
				applyAfter: applyAfterMs ? resolveUpdateCheckTimestamp(applyAfterMs) : void 0
			});
			else if (recentAttemptForSameVersion) params.log.info("auto-update deferred (recent attempt exists)", {
				version: resolved.version,
				tag
			});
			else updateCampaign.announce({
				target,
				inspect: params.activeWorkInspectors,
				onChange: onCampaignChange,
				apply: async ({ forced }) => await runCampaignUpdate({
					channel,
					mode: status.packageManager,
					version: resolvedVersion,
					tag,
					forced,
					root: root ?? status.root ?? void 0,
					log: params.log,
					runAuto,
					campaign: updateCampaign,
					signal: params.signal
				})
			});
		}
	} else {
		if (channel === "extended-stable") clearAvailabilityState(nextState);
		else {
			clearAvailabilityState(nextState);
			clearAutoState(nextState);
		}
		setUpdateAvailableCache({
			next: null,
			onUpdateAvailableChange: params.onUpdateAvailableChange
		});
		updateCampaign.clear();
		setUpdateScheduleCache({
			next: withoutTarget(updateScheduleCache ?? initialSchedule),
			onUpdateScheduleChange: params.onUpdateScheduleChange
		});
	}
	writeState(nextState);
}
function scheduleGatewayUpdateCheck(params) {
	updateCheckLifecycle?.abort();
	const lifecycle = new AbortController();
	updateCheckLifecycle = lifecycle;
	const stopRemoteCatalogRefresh = scheduleRemoteModelCatalogRefresh(params);
	let timer = null;
	let running = false;
	const tick = async () => {
		if (lifecycle.signal.aborted || running) return;
		running = true;
		try {
			await runGatewayUpdateCheck({
				...params,
				signal: lifecycle.signal
			});
		} catch {} finally {
			running = false;
		}
		if (lifecycle.signal.aborted) return;
		const intervalMs = resolveCheckIntervalMs(params.cfg, updateScheduleCache?.install?.kind);
		timer = setTimeout(() => {
			tick();
		}, intervalMs);
	};
	tick();
	return () => {
		stopRemoteCatalogRefresh();
		lifecycle.abort();
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
		if (updateCheckLifecycle === lifecycle) gatewayUpdateCampaign.clear();
	};
}
const STARTUP_CATALOG_RETRY_MS = 1_000;
const STARTUP_CATALOG_MAX_DELAY_MS = 30_000;
function scheduleRemoteModelCatalogRefresh(params) {
	let stopped = false;
	let timer = null;
	let running = false;
	let activeAbortController = null;
	const tick = async () => {
		if (stopped || running) return;
		running = true;
		const abortController = new AbortController();
		activeAbortController = abortController;
		const result = await refreshRemoteModelCatalog({
			config: params.cfg,
			signal: abortController.signal
		});
		if (activeAbortController === abortController) activeAbortController = null;
		running = false;
		if (stopped) return;
		if (result.status === "error") params.log.info("remote model catalog refresh failed", { error: result.error });
		else if (result.status === "updated") params.log.info("remote model catalog updated; restart the Gateway to apply it", {
			providers: result.providers,
			models: result.models,
			generatedAt: result.generatedAt
		});
		const nextCheckInMs = result.status === "fresh" ? result.nextCheckInMs : REMOTE_MODEL_CATALOG_TTL_MS;
		timer = setTimeout(() => void tick(), nextCheckInMs);
		timer.unref?.();
	};
const pending = params.activeWorkInspectors?.getPendingReplies ?? getTotalPendingReplies;
    const deadline = Date.now() + STARTUP_CATALOG_MAX_DELAY_MS;
    const scheduleFirstCheck = ()=>{
        timer = setTimeout(()=>{
            if (stopped) {
                return;
            }
            if (Date.now() < deadline && pending() > 0) {
                scheduleFirstCheck();
                return;
            }
            void tick();
        }, STARTUP_CATALOG_RETRY_MS);
        timer.unref?.();
    };
    scheduleFirstCheck();
    return () => {
		stopped = true;
		activeAbortController?.abort();
		activeAbortController = null;
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
	};
}
//#endregion
export { refreshGatewayUpdateStatus as a, gatewayUpdateCampaign as c, initializeGatewayUpdateStatus as i, getUpdateEffectiveChannel as n, runGatewayUpdateCheck as o, getUpdateSchedule as r, scheduleGatewayUpdateCheck as s, getUpdateAvailable as t };
