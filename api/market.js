// GET /api/market — OpenLaunch Bot Market, public read-only.
//  launches: newest tokens launched through OpenLaunch Bot (agent name,
//            token logo, token, Trade on OpenLaunch link), from
//            api/_market.js.
//  top:      Top 5 OpenLaunch exactly as openlaunch.lol/?sort=volume.
//  graduated: live OpenLaunch tokens at/above the $20,000 market-cap
//            graduation line (OpenLaunch launches straight to a pool, so
//            there is no bonding-curve migration to report).
//  ?imageFor=0x…: resolve one token's logo from its public OpenLaunch
//            page. This backfills launches recorded before the logo URL
//            was kept in browser-local Market history. The upstream URL
//            is fixed-host/fixed-path and the token is address-validated,
//            so this is not a general-purpose proxy.
import { listLaunches } from './_market.js';

const ADDRESS = /^0x[a-fA-F0-9]{40}$/;

// Top 5 exactly as https://openlaunch.lol/?sort=volume — all chains,
// all-time volume (the page's default window), API order preserved.
// Featured only: never counted as OpenLaunch Bot agent launches, never
// under New. No static fallback: stale rows would not match the page.
const FEATURED_TOP = [];
const CHAIN_LABEL = { base: 'Base', arc: 'Arc', robinhood: 'Robinhood', elysium: 'Elysium' };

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

// Real DexScreener stats: 24h volume summed across the token's Base pairs,
// market cap from its largest pair. Nulls when no indexer reports the token.
async function tokenStats(token) {
  try {
    const r = await fetch('https://api.dexscreener.com/tokens/v1/base/' + token,
      { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return { volume24h: null, marketCap: null };
    const pairs = await r.json().catch(() => []);
    const mine = (Array.isArray(pairs) ? pairs : [])
      .filter(p => p.baseToken && String(p.baseToken.address).toLowerCase() === String(token).toLowerCase());
    if (!mine.length) return { volume24h: null, marketCap: null };
    return {
      volume24h: mine.reduce((s, p) => s + Number((p.volume || {}).h24 || 0), 0),
      marketCap: Math.max(...mine.map(p => Number(p.marketCap || p.fdv || 0))) || null,
    };
  } catch { return { volume24h: null, marketCap: null }; }
}


// Live Top 5 mirroring openlaunch.lol/?sort=volume exactly: same public
// list API the page uses, sort=volume with its defaults (window=all,
// all chains), first 5 in API order. Volume = all-time volume_usd,
// market cap = live fdv_usd, holders = live holders count.
async function openLaunchTop5() {
  try {
    const r = await fetch('https://openlaunch.lol/api/launch/list?sort=volume&limit=5',
      { headers: { accept: 'application/json', 'user-agent': 'OpenLaunchBot/1.0 (+https://openlaunch-bot.vercel.app)' },
        signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    const rows = (j && Array.isArray(j.launches) ? j.launches : [])
      .filter(x => x && ADDRESS.test(String(x.token || '')))
      .slice(0, 5)
      .map((x, i) => ({
        featured: true,
        rank: i + 1,
        agentName: '★ Top 5 OpenLaunch',
        agentId: '#' + (i + 1) + ' · ' + (CHAIN_LABEL[x.chain] || String(x.chain || '')),
        chain: String(x.chain || ''),
        chainLabel: CHAIN_LABEL[x.chain] || String(x.chain || ''),
        xhandle: x.x_handle ? '@' + String(x.x_handle).replace(/^@/, '') : null,
        name: String(x.name || 'Token'),
        symbol: String(x.symbol || ''),
        token: String(x.token),
        image: cleanImage(x.image_url),
        tradeUrl: 'https://openlaunch.lol/t/' + String(x.chain || 'base') + '/' + String(x.token),
        ts: x.block_time ? Date.parse(x.block_time) || null : null,
        volume: Number(x.volume_usd || 0),
        volume24h: Number(x.volume_24h_usd || 0),
        marketCap: Number.isFinite(Number(x.fdv_usd)) ? Number(x.fdv_usd) : null,
        holders: Number.isFinite(Number(x.holders)) ? Number(x.holders) : null,
      }));
    return rows.length ? rows : null;
  } catch { return null; }
}

// Graduated: live OpenLaunch tokens whose market cap (FDV USD) has crossed
// the $20,000 graduation line, from the same public list API sorted by
// all-time volume. Absurd fake-quote FDVs are excluded. Sorted by market
// cap, highest first, max 20. Featured only — never agent launches.
async function openLaunchGraduated() {
  try {
    const r = await fetch('https://openlaunch.lol/api/launch/list?sort=volume&limit=100',
      { headers: { accept: 'application/json', 'user-agent': 'OpenLaunchBot/1.0 (+https://openlaunch-bot.vercel.app)' },
        signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    const rows = (j && Array.isArray(j.launches) ? j.launches : [])
      .filter(x => x && ADDRESS.test(String(x.token || '')) &&
        Number(x.fdv_usd) >= 20000 && Number(x.fdv_usd) < 1000000 && Number(x.volume_usd) > 0)
      .sort((a, b) => Number(b.fdv_usd) - Number(a.fdv_usd))
      .slice(0, 20)
      .map((x, i) => ({
        featured: true,
        graduated: true,
        rank: i + 1,
        agentName: '🎓 Graduated',
        agentId: '#' + (i + 1) + ' · ' + (CHAIN_LABEL[x.chain] || String(x.chain || '')),
        chain: String(x.chain || ''),
        chainLabel: CHAIN_LABEL[x.chain] || String(x.chain || ''),
        xhandle: x.x_handle ? '@' + String(x.x_handle).replace(/^@/, '') : null,
        name: String(x.name || 'Token'),
        symbol: String(x.symbol || ''),
        token: String(x.token),
        image: cleanImage(x.image_url),
        tradeUrl: 'https://openlaunch.lol/t/' + String(x.chain || 'base') + '/' + String(x.token),
        ts: x.block_time ? Date.parse(x.block_time) || null : null,
        volume: Number(x.volume_usd || 0),
        volume24h: Number(x.volume_24h_usd || 0),
        marketCap: Number(x.fdv_usd),
        holders: Number.isFinite(Number(x.holders)) ? Number(x.holders) : null,
      }));
    return rows;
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
      return { ...launch, image, ...(await tokenStats(launch.token)) };
    }));
    const [featuredLive, graduatedLive] = await Promise.all([openLaunchTop5(), openLaunchGraduated()]);
    const featured = featuredLive || FEATURED_TOP;
    const graduated = graduatedLive || [];
    const top = featured;
    res.setHeader('cache-control', 'public, s-maxage=60, stale-while-revalidate=120');
    return res.status(200).json({ configured, count: enriched.length, launches: enriched, featured, topOpenLaunch: featured, graduated, top });
  } catch {
    return res.status(200).json({ configured: true, count: 0, launches: [], featured: FEATURED_TOP, graduated: [], top: FEATURED_TOP, message: 'Market history is temporarily unavailable.' });
  }
}
