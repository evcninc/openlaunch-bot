// OpenLaunch Bot Market — launch history (agent name + token + trade link).
// Stored in Upstash KV when configured (same store as quota), else a
// per-instance memory list. Recording must never fail a launch.
const LIST_KEY = 'olb:launches';
const MAX_HISTORY = 200;
const mem = [];

const kv = () => ({
  url: String(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/$/, ''),
  token: String(process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim(),
});
export const hasKv = () => !!(kv().url && kv().token);

async function kvCmd(...args) {
  const { url, token } = kv();
  const r = await fetch(url, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(args), signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('KV error (' + r.status + ')');
  return j.result;
}

// Public-safe fields only: agent name/id, token, trade link — no secrets.
export async function recordLaunch({ agentName, agentId, xhandle, name, symbol, token, txHash, tax, creator, image }) {
  if (!token) return false;
  const entry = {
    agentName: String(agentName || '').slice(0, 40),
    agentId: String(agentId || '').slice(0, 40),
    xhandle: String(xhandle || '').slice(0, 16),
    name: String(name || '').slice(0, 60),
    symbol: String(symbol || '').slice(0, 10),
    token,
    txHash: txHash || null,
    tax: typeof tax === 'number' ? tax : null,
    creator: creator || null,
    image: image || null,
    tradeUrl: 'https://openlaunch.lol/t/base/' + token,
    ts: Date.now(),
  };
  if (hasKv()) {
    await kvCmd('LPUSH', LIST_KEY, JSON.stringify(entry));
    await kvCmd('LTRIM', LIST_KEY, 0, MAX_HISTORY - 1);
  } else {
    mem.unshift(entry);
    if (mem.length > MAX_HISTORY) mem.length = MAX_HISTORY;
  }
  return true;
}

export async function listLaunches(limit = 50) {
  if (!hasKv()) return { configured: false, launches: mem.slice(0, limit) };
  const rows = await kvCmd('LRANGE', LIST_KEY, 0, Math.max(0, limit - 1));
  const launches = (rows || []).map(r => { try { return JSON.parse(r); } catch { return null; } })
    .filter(x => x && x.token)
    .map(x => ({ ...x, tradeUrl: x.tradeUrl || ('https://openlaunch.lol/t/base/' + x.token) }));
  return { configured: true, launches };
}
