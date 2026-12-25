// GET /api/market — OpenLaunch Bot Market, public read-only.
//  launches: newest tokens launched through OpenLaunch Bot (agent name,
//            token, Trade on OpenLaunch link), from api/_market.js.
//  top:      the same launches ranked by real 24h volume (DexScreener,
//            Base). Volume is null when no indexer reports it yet —
//            shown honestly as "—", never invented.
import { listLaunches } from './_market.js';

async function volume24h(token) {
  try {
    const r = await fetch('https://api.dexscreener.com/tokens/v1/base/' + token,
      { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const pairs = await r.json().catch(() => []);
    const mine = (Array.isArray(pairs) ? pairs : [])
      .filter(p => p.baseToken && String(p.baseToken.address).toLowerCase() === String(token).toLowerCase());
    if (!mine.length) return null;
    return mine.reduce((s, p) => s + Number((p.volume || {}).h24 || 0), 0);
  } catch { return null; }
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });
  try {
    const { configured, launches } = await listLaunches(50);
    const enriched = await Promise.all(launches.map(async l => ({ ...l, volume24h: await volume24h(l.token) })));
    const top = [...enriched].sort((a, b) => (b.volume24h ?? -1) - (a.volume24h ?? -1)).slice(0, 10);
    res.setHeader('cache-control', 'public, s-maxage=60, stale-while-revalidate=120');
    return res.status(200).json({ configured, count: enriched.length, launches: enriched, top });
  } catch {
    return res.status(200).json({ configured: true, count: 0, launches: [], top: [], message: 'Market history is temporarily unavailable.' });
  }
}
