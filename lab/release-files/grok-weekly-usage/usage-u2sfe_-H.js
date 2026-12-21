import { a as asOptionalRecord } from "./record-coerce-DItp3I4t.js";
import { l as normalizeOptionalString } from "./string-coerce-CIXf7egm.js";
import { m as readProviderJsonResponse } from "./provider-http-errors-Bx1_sbMM.js";
import { r as clampPercent } from "./provider-usage.shared-BKgwfwAS.js";
import "./string-coerce-runtime-GQa0ehRA.js";
import "./provider-http-DHxbXo6-.js";
import { S as fetchJson, x as buildUsageHttpErrorSnapshot } from "./provider-usage-D-XiPJf_.js";
//#region extensions/xai/usage.ts
const XAI_PROVIDER_ID = "xai";
const SUPERGROK_BILLING_URL = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
const SUPERGROK_CLIENT_MODE = "cli";
const SUPERGROK_CLIENT_VERSION = "1.0.4";
const MAX_PLAN_CHARS = 128;
const MAX_EXACT_INTEGER = 9007199254740991;
function parseCentValue(value) {
	const raw = asOptionalRecord(value)?.val;
	if (raw === void 0 || raw === null) return 0;
	if (typeof raw === "number" && Number.isInteger(raw)) return raw;
	if (typeof raw === "string" && /^-?\d+$/.test(raw.trim())) return Number.parseInt(raw.trim(), 10);
}
function parseMoneyValue(value) {
	const cents = parseCentValue(value);
	if (cents === void 0 || cents < 0 || cents > MAX_EXACT_INTEGER) return;
	return cents / 100;
}
function parsePlan(value) {
	const plan = normalizeOptionalString(value);
	if (!plan || plan.length > MAX_PLAN_CHARS || hasControlCharacter(plan)) return;
	return plan;
}
function hasControlCharacter(value) {
	for (let index = 0; index < value.length; index += 1) if (value.charCodeAt(index) < 32) return true;
	return false;
}
function parseResetAt(value) {
	if (typeof value !== "string") return;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : void 0;
}
function parsePercent(value) {
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return;
	return clampPercent(value);
}
function isUnusedUnifiedWeek(config, period) {
    if (config.isUnifiedBillingUser !== true || period?.type !== "USAGE_PERIOD_TYPE_WEEKLY" || typeof period.start !== "string" || typeof period.end !== "string" || period.start !== config.billingPeriodStart || period.end !== config.billingPeriodEnd || [
        "onDemandCap",
        "onDemandUsed",
        "prepaidBalance"
    ].some((key)=>asOptionalRecord(config[key])?.val !== 0) || [
        "creditUsagePercent",
        "credit_usage_percent",
        "used",
        "monthlyLimit",
        "monthly_limit",
        "productUsage",
        "product_usage",
        "includedUsed",
        "totalUsed"
    ].some((key)=>Object.hasOwn(config, key))) {
        return false;
    }
    const start = Date.parse(period.start);
    const end = Date.parse(period.end);
    const now = Date.now();
    return end - start === 7 * 86_400_000 && start <= now && now < end;
}
function resolveUsageWindow(config) {
    const currentPeriod = asOptionalRecord(config["currentPeriod"] ?? config["current_period"]);
    const explicitPercent = parsePercent(config["creditUsagePercent"] ?? config["credit_usage_percent"]);
    const used = parseCentValue(config["used"]);
    const monthlyLimit = parseCentValue(config["monthlyLimit"] ?? config["monthly_limit"]);
    const legacyPercent = used !== undefined && monthlyLimit !== undefined && monthlyLimit > 0 && used >= 0 ? parsePercent(used / monthlyLimit * 100) : undefined;
    const percent = explicitPercent ?? legacyPercent ?? (isUnusedUnifiedWeek(config, currentPeriod) ? 0 : undefined);
    if (percent === undefined) {
        return undefined;
    }
    const periodType = normalizeOptionalString(currentPeriod?.type) ?? "";
    const label = periodType.endsWith("WEEKLY") ? "Weekly" : periodType.endsWith("MONTHLY") || monthlyLimit !== undefined || config["billingPeriodEnd"] !== undefined || config["billing_period_end"] !== undefined ? "Monthly" : "Usage";
    const resetAt = parseResetAt(currentPeriod?.end ?? config["billingPeriodEnd"] ?? config["billing_period_end"]);
    return {
        label,
        usedPercent: percent,
        ...resetAt !== undefined ? {
            resetAt
        } : {}
    };
}
function resolveBilling(config) {
	const prepaid = parseMoneyValue(config["prepaidBalance"] ?? config["prepaid_balance"]);
	if (prepaid === void 0) return;
	return [{
		type: "balance",
		label: "Prepaid balance",
		amount: prepaid,
		unit: "USD"
	}];
}
function buildSuperGrokUsageSnapshot(data) {
	const payload = asOptionalRecord(data);
	const config = asOptionalRecord(payload?.["config"]);
	if (!config) return {
		provider: XAI_PROVIDER_ID,
		displayName: "SuperGrok",
		windows: [],
		error: "Malformed billing response"
	};
	const window = resolveUsageWindow(config);
	if (!window) return {
		provider: XAI_PROVIDER_ID,
		displayName: "SuperGrok",
		windows: [],
		error: "No usage data"
	};
	return {
		provider: XAI_PROVIDER_ID,
		displayName: "SuperGrok",
		windows: [window],
		billing: resolveBilling(config),
		plan: parsePlan(payload?.["subscription_tier"] ?? payload?.["subscriptionTier"]) ?? "SuperGrok"
	};
}
async function fetchXaiUsage(token, timeoutMs, fetchFn) {
	const response = await fetchJson(SUPERGROK_BILLING_URL, {
		method: "GET",
		headers: {
			Authorization: `Bearer ${token}`,
			Accept: "application/json",
			"x-grok-client-mode": SUPERGROK_CLIENT_MODE,
			"x-grok-client-version": SUPERGROK_CLIENT_VERSION
		}
	}, timeoutMs, fetchFn);
	if (!response.ok) {
		await response.body?.cancel().catch(() => void 0);
		return buildUsageHttpErrorSnapshot({
			provider: XAI_PROVIDER_ID,
			status: response.status,
			tokenExpiredStatuses: [401, 403]
		});
	}
	try {
		return buildSuperGrokUsageSnapshot(await readProviderJsonResponse(response, "xai-usage"));
	} catch {
		return {
			provider: XAI_PROVIDER_ID,
			displayName: "SuperGrok",
			windows: [],
			error: "Malformed billing response"
		};
	}
}
//#endregion
export { fetchXaiUsage as t };
