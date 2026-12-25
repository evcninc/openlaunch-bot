// GET /api/market — OpenLaunch Bot Market, public read-only.
//  launches: newest tokens launched through OpenLaunch Bot (agent name,
//            token logo, token, Trade on OpenLaunch link), from
//            api/_market.js.
//  top:      the same launches ranked by real 24h volume (DexScreener,
//            Base). Volume is null when no indexer reports it yet —
//            shown honestly as "—", never invented.
//  ?imageFor=0x…: resolve one token's logo from its public OpenLaunch
//            page. This backfills launches recorded before the logo URL
//            was kept in browser-local Market history. The upstream URL
//            is fixed-host/fixed-path and the token is address-validated,
//            so this is not a general-purpose proxy.
import { listLaunches } from './_market.js';

const ADDRESS = /^0x[a-fA-F0-9]{40}$/;

function cleanImage(value) {
  let url = String(value || '').trim().replace(/\\\//g, '/');
  if (/^ipfs:\/\//i.test(url)) {
    url = 'https://gateway.pinata.cloud/ipfs/' +
      url.replace(/^ipfs:\/\//i, '').replace(/^ipfs\//i, '');
  }
  if (url.length > 500) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    if (parsed.hostname === 'openlaunch.lol' && parsed.pathname.includes('opengraph-image')) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function extractTokenImage(html, token) {
  if (!ADDRESS.test(String(token || ''))) return null;
  const lower = String(token).toLowerCase();
  // Next.js RSC payloads escape quotes; normalise before matching.
  const text = String(html || '').replace(/\\"/g, '"').replace(/\\\//g, '/');
  const patterns = [
    // Header/avatar component: {"token":"0x…","symbol":"FS","image":"https://…"}
    new RegExp('"token"\\s*:\\s*"' + lower + '"[^}]{0,900}?"image(?:_url)?"\\s*:\\s*"([^"]+)"', 'i'),
    // Feed/launch object, in case field order changes around the token.
    new RegExp('"image(?:_url)?"\\s*:\\s*"([^"]+)"[^}]{0,900}?"token"\\s*:\\s*"' + lower + '"', 'i'),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const image = match && cleanImage(match[1]);
    if (image) return image;
  }
  return null;
}

async function resolveTokenImage(token) {
  if (!ADDRESS.test(String(token || ''))) return null;
  try {
    const response = await fetch('https://openlaunch.lol/t/base/' + token, {
      headers: { accept: 'text/html', 'user-agent': 'OpenLaunchBot/1.0 (+https://openlaunch-bot.vercel.app)' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    return extractTokenImage(await response.text(), token);
  } catch {
    return null;
  }
}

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
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });

  const imageFor = req.query && req.query.imageFor;
  if (imageFor) {
    if (!ADDRESS.test(String(imageFor))) {
      return res.status(400).json({ error: 'imageFor must be a Base token address' });
    }
    const image = await resolveTokenImage(imageFor);
    res.setHeader('cache-control', 'public, s-maxage=86400, stale-while-revalidate=604800');
    return res.status(200).json({ token: imageFor, image });
  }

  try {
    const { configured, launches } = await listLaunches(50);
    let imageLookups = 0;
    const enriched = await Promise.all(launches.map(async launch => {
      let image = cleanImage(launch.image || launch.imageUrl || launch.image_url);
      if (!image && imageLookups < 20) {
        imageLookups += 1;
        image = await resolveTokenImage(launch.token);
      }
      return { ...launch, image, volume24h: await volume24h(launch.token) };
    }));
    const top = [...enriched].sort((a, b) => (b.volume24h ?? -1) - (a.volume24h ?? -1)).slice(0, 10);
    res.setHeader('cache-control', 'public, s-maxage=60, stale-while-revalidate=120');
    return res.status(200).json({ configured, count: enriched.length, launches: enriched, top });
  } catch {
    return res.status(200).json({ configured: true, count: 0, launches: [], top: [], message: 'Market history is temporarily unavailable.' });
  }
}
