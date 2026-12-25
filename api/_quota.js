// OpenLaunch Bot daily quota — hard lock per X ACCOUNT (EL, 2026-12-25).
//
// The limit is 2 launches/day per verified X handle, NOT per agent id:
// logging out and creating/verifying a brand-new agent with the same X
// account must still count against the same allowance (0 remaining stays
// 0). The agent id is counted too, so swapping X accounts on one agent
// cannot reset it either — whichever counter hits 2 first blocks.
//
// Counters live in Upstash KV (server-side, cross-instance, survives
// logout / new agent / new browser / incognito). There is deliberately
// NO memory fallback for live launches: without KV the relayer refuses
// to broadcast (fail-closed), because a per-instance counter can be
// reset by a cold start and would silently break the lock.
export const DAILY_LIMIT = 2;

const kv = () => ({
  url: String(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/$/, ''),
  token: String(process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim(),
});
export const hasKv = () => !!(kv().url && kv().token);

export function normalizeXHandle(value) {
  const h = String(value || '').trim().replace(/^@/, '').toLowerCase();
  return /^[a-z0-9_]{1,15}$/.test(h) ? h : null;
}

const day = () => new Date().toISOString().slice(0, 10); // UTC day
const xKey = (handle, d = day()) => `olb:quota:x:${d}:${handle}`;
const agentKey = (id, d = day()) => `olb:quota:agent:${d}:${String(id).toLowerCase()}`;

// Launches that already happened before this lock existed, so installing
// KV mid-day cannot hand anyone a fresh allowance. Fees Checker $FS was
// launched 2026-12-25 via @FeesChecker_ (agent fesschecker).
const SEED = { '2026-12-25': { feeschecker_: 1 } };
const seedFor = handle => (SEED[day()] || {})[handle] || 0;

async function kvCmd(...args) {
  const { url, token } = kv();
  const r = await fetch(url, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(args), signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('KV ' + r.status);
  return j.result;
}

// Atomic reserve: seed-floor the X counter, then increment BOTH counters
// only if both are under the limit. Returns { ok, xUsed, agentUsed }.
const RESERVE_LUA = `
local seed = tonumber(ARGV[1]); local limit = tonumber(ARGV[2])
local x = tonumber(redis.call('GET', KEYS[1]) or '0')
if x < seed then x = seed; redis.call('SET', KEYS[1], x) end
local a = tonumber(redis.call('GET', KEYS[2]) or '0')
if x >= limit or a >= limit then return {0, x, a} end
x = redis.call('INCR', KEYS[1]); a = redis.call('INCR', KEYS[2])
redis.call('EXPIRE', KEYS[1], 90000); redis.call('EXPIRE', KEYS[2], 90000)
return {1, x, a}`;
const RELEASE_LUA = `
local seed = tonumber(ARGV[1])
local x = tonumber(redis.call('GET', KEYS[1]) or '0')
if x > seed then x = redis.call('DECR', KEYS[1]) end
local a = tonumber(redis.call('GET', KEYS[2]) or '0')
if a > 0 then a = redis.call('DECR', KEYS[2]) end
return {x, a}`;

export async function quotaState(handle, agentId) {
  if (!hasKv()) return { configured: false, used: null, remaining: null, dailyLimit: DAILY_LIMIT };
  const [x, a] = await Promise.all([
    kvCmd('GET', xKey(handle)),
    agentId ? kvCmd('GET', agentKey(agentId)) : Promise.resolve(0),
  ]);
  const used = Math.max(parseInt(x || '0', 10) || 0, parseInt(a || '0', 10) || 0, seedFor(handle));
  return { configured: true, used, remaining: Math.max(0, DAILY_LIMIT - used), dailyLimit: DAILY_LIMIT };
}

export async function reserveQuota(handle, agentId) {
  const [ok, xUsed, agentUsed] = await kvCmd('EVAL', RESERVE_LUA, 2,
    xKey(handle), agentKey(agentId), seedFor(handle), DAILY_LIMIT);
  const used = Math.max(Number(xUsed) || 0, Number(agentUsed) || 0);
  return { ok: Number(ok) === 1, used, remaining: Math.max(0, DAILY_LIMIT - used) };
}

export async function releaseQuota(handle, agentId) {
  try { await kvCmd('EVAL', RELEASE_LUA, 2, xKey(handle), agentKey(agentId), seedFor(handle)); } catch {}
}
