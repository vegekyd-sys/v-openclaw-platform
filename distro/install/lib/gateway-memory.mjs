// The Gateway unit's memory ceiling (systemd/openclaw-gateway.service MemoryMax, MemoryHigh). With
// no swap and OOMPolicy=continue, a child that runs past MemoryMax (an ffmpeg, a render) is OOM-killed
// inside the Gateway's own cgroup and the Gateway keeps running; without a ceiling the whole machine
// thrashes instead (车脉 2026-12-14: 33 HEVC sources in one ffmpeg, 1 hour with no SSH and no OOM kill).
//
// MemoryMax is 85% of RAM, as on V (52G on its 61G machine). MemoryHigh stays off (infinity), unlike
// V's 48G: the Gateway's cgroup has MemorySwapMax=0, so above High the kernel can only throttle. On the
// test box a child past High sat between High and Max for 5 minutes, the whole cgroup (the Gateway too)
// stalled 90% of the time and nothing was killed; with Max alone it was killed in 3.5 seconds.
//
// install.env V_GATEWAY_MEMORY_MAX / V_GATEWAY_MEMORY_HIGH override either one: a systemd size
// (27G, 27648M), a percentage of RAM (85%), or infinity (no ceiling).

const MIB = 1048576;
const SUFFIX = { '': 1 / MIB, K: 1 / 1024, M: 1, G: 1024, T: 1048576 };

export const MAX_RATIO = 0.85;
/** Left to the rest of the machine (sshd, journald, the other v-* services) above MemoryMax. */
export const RESERVE_MIB = 2048;
/** On small machines the reserve gives way so that the Gateway (its V8 heap alone is 2G) still gets 75%. */
export const MAX_FLOOR = 0.75;

/** A systemd memory value from install.env, in MiB (Infinity for infinity); throws on anything else. */
export function parseMemory(value, totalMiB, key) {
  const v = String(value).trim();
  if (/^infinity$/i.test(v)) return Infinity;
  let mib;
  const pct = /^(\d+(?:\.\d+)?)%$/.exec(v);
  const size = /^(\d+(?:\.\d+)?)([KMGT]?)$/i.exec(v);
  if (pct) {
    if (Number(pct[1]) <= 0 || Number(pct[1]) > 100) throw new Error(`${key}=${v}: a percentage must be in (0, 100]`);
    mib = Math.floor((totalMiB * Number(pct[1])) / 100);
  } else if (size) {
    mib = Math.floor(Number(size[1]) * SUFFIX[size[2].toUpperCase()]);
  } else {
    throw new Error(`${key}=${v}: use a size like 27G or 27648M, a percentage like 85%, or infinity`);
  }
  if (mib < 1024) throw new Error(`${key}=${v}: below 1G, the Gateway itself would not fit`);
  return mib;
}

const render = (mib) => (mib === Infinity ? 'infinity' : `${mib}M`);

/**
 * { high, max } for the unit (`27209M` or `infinity`) plus the MiB values. Default Max: 85% of RAM,
 * leaving at least 2G to the rest of the machine (but never under 75% of RAM). Default High: infinity.
 */
export function gatewayMemoryLimits(totalBytes, env = {}) {
  const totalMiB = Math.floor(totalBytes / MIB);
  const max = env.V_GATEWAY_MEMORY_MAX
    ? parseMemory(env.V_GATEWAY_MEMORY_MAX, totalMiB, 'V_GATEWAY_MEMORY_MAX')
    : Math.max(Math.min(Math.floor(totalMiB * MAX_RATIO), totalMiB - RESERVE_MIB), Math.floor(totalMiB * MAX_FLOOR));
  const high = env.V_GATEWAY_MEMORY_HIGH ? parseMemory(env.V_GATEWAY_MEMORY_HIGH, totalMiB, 'V_GATEWAY_MEMORY_HIGH') : Infinity;
  if (high !== Infinity && high > max) throw new Error(`V_GATEWAY_MEMORY_HIGH (${render(high)}) is above V_GATEWAY_MEMORY_MAX (${render(max)})`);
  return { high: render(high), max: render(max), highMiB: high, maxMiB: max, totalMiB };
}
