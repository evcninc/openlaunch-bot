// OpenLaunch Bot relayer — server-side only (Vercel function).
// Secrets come from Vercel env, never chat/browser/repo:
//   RELAYER_PRIVATE_KEY  hot wallet that only pays gas (keep nearly empty)
//   LAUNCH_ENABLED=true  required before any real broadcast (default simulate)
//   BASE_RPC_URL         optional custom Base RPC
//   PINATA_JWT           optional, pin uploaded logo to IPFS
//   KV_REST_API_URL/KV_REST_API_TOKEN (or UPSTASH_*) REQUIRED for live
//     launch: hard quota lock 2/day per X account (fail-closed without)
//
// Launch goes to the canonical OpenLaunch factory on Base. Fee split is
// fixed on-chain in the locker recipients at launch (EL):
//   creator wallet 90% (9000 bps) · OpenLaunch Bot platform 10% (1000 bps)
// of the trading fee the user picks (OpenLaunch options: 0% / 1% / 3%).
import { createPublicClient, createWalletClient, fallback, http, isAddress, parseEventLogs, keccak256, toHex } from 'viem';
import { base } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { randomBytes } from 'node:crypto';
import { recordLaunch } from './_market.js';
import { DAILY_LIMIT, hasKv, normalizeXHandle, quotaState, reserveQuota, releaseQuota } from './_quota.js';

const FACTORY = '0x815542E8b392389A1389E22E588E4B62A67Ade72';
const PLATFORM_WALLET = '0x3bd4559900db4006275879ae40a1454fe1319f34';
const CREATOR_BPS = 9000, PLATFORM_BPS = 1000;
const START_TICK = 184200; // ~10 ETH FDV at 1B supply (OpenLaunch docs)

const ABI = [{
  type: 'function', name: 'launch', stateMutability: 'nonpayable',
  inputs: [{ name: 'p', type: 'tuple', components: [
    { name: 'name', type: 'string' }, { name: 'symbol', type: 'string' },
    { name: 'metadataURI', type: 'string' }, { name: 'quote', type: 'address' },
    { name: 'supply', type: 'uint256' }, { name: 'startTick', type: 'int24' },
    { name: 'lpFee', type: 'uint24' }, { name: 'salt', type: 'bytes32' },
    { name: 'recipients', type: 'tuple[]', components: [
      { name: 'payout', type: 'address' }, { name: 'bps', type: 'uint16' }] },
  ] }],
  outputs: [{ name: 'token', type: 'address' }, { name: 'tokenId', type: 'uint256' }],
}, {
  type: 'event', name: 'Launched',
  inputs: [
    { name: 'token', type: 'address', indexed: true },
    { name: 'tokenId', type: 'uint256', indexed: true },
    { name: 'launcher', type: 'address', indexed: true },
    { name: 'quote', type: 'address' }, { name: 'poolId', type: 'bytes32' },
    { name: 'startTick', type: 'int24' }, { name: 'lpFee', type: 'uint24' },
    { name: 'supply', type: 'uint256' }, { name: 'metadataURI', type: 'string' }],
}];

function transport() {
  const urls = [process.env.BASE_RPC_URL, 'https://base-rpc.publicnode.com',
    'https://base.llamarpc.com', 'https://mainnet.base.org']
    .filter((u, i, a) => u && a.indexOf(u) === i);
  return fallback(urls.map(u => http(u, { batch: false, retryCount: 3, retryDelay: 800, timeout: 20000 })),
    { rank: false, retryCount: 2, retryDelay: 800 });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const transient = e => /block not found|requested resource not found|header not found|unknown block|missing trie|timeout|fetch failed|econnreset|502|503/i.test(String(e?.message || e));
async function retry(fn) {
  let last;
  for (let i = 0; i < 3; i++) {
    try { return await fn(); } catch (e) { last = e; if (!transient(e) || i === 2) throw e; await sleep(1500 * (i + 1)); }
  } throw last;
}

// Daily quota: hard lock 2/day per X ACCOUNT (api/_quota.js) — logout,
// a new agent, or a new browser with the same X handle still counts.

function parseLogo(d) {
  if (!d) return null;
  const m = typeof d === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(d);
  if (!m) return { error: 'Logo must be PNG, JPG, WebP or GIF.' };
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 1000000) return { error: 'Logo too big (max 1 MB).' };
  const ok = { png: buf[0] === 0x89 && buf[1] === 0x50, jpeg: buf[0] === 0xff && buf[1] === 0xd8,
    gif: buf.toString('ascii', 0, 4) === 'GIF8',
    webp: buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP' }[m[1]];
  return ok ? { buf, mime: 'image/' + m[1], ext: m[1] === 'jpeg' ? 'jpg' : m[1], size: buf.length }
            : { error: 'Logo file does not match its image type.' };
}
async function pinLogo(logo) {
  const jwt = String(process.env.PINATA_JWT || '').trim().replace(/^Bearer\s+/i, '');
  const form = new FormData();
  form.append('file', new Blob([logo.buf], { type: logo.mime }), 'openlaunch-bot-logo.' + logo.ext);
  form.append('network', 'public'); form.append('name', 'openlaunch-bot-logo.' + logo.ext);
  const r = await fetch('https://uploads.pinata.cloud/v3/files',
    { method: 'POST', headers: { authorization: 'Bearer ' + jwt }, body: form });
  const j = await r.json().catch(() => ({}));
  const cid = j?.data?.cid || j?.cid || j?.IpfsHash;
  if (!r.ok || !cid) throw new Error('Logo upload to IPFS failed. Nothing was sent.');
  return 'https://gateway.pinata.cloud/ipfs/' + cid;
}

export function feeRecipients(creator) {
  if (creator.toLowerCase() === PLATFORM_WALLET) return [{ payout: PLATFORM_WALLET, bps: 10000 }];
  return [{ payout: creator, bps: CREATOR_BPS }, { payout: PLATFORM_WALLET, bps: PLATFORM_BPS }];
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const b = req.body || {};
  const agent = b.agent || {};
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  const symbol = typeof b.symbol === 'string' ? b.symbol.trim().toUpperCase() : '';
  const tax = Number(b.tax ?? 1);
  const creator = typeof b.creatorWallet === 'string' ? b.creatorWallet.trim() : '';
  const badTag = (v) => { const s = String(v || '').toUpperCase().replace(/^OLB-/, ''); return s === 'XXXXXX' || s === 'ABC123' || s === 'XYZ789' || /^(.)\1{5}$/.test(s); };
  if (!agent.verified || !/^OLB-[A-Za-z0-9-]{3,}$/.test(agent.id || '') || !agent.name || badTag(agent.id) || (agent.code && badTag(agent.code)))
    return res.status(400).json({ message: 'Verify your agent with an X post first. Nothing was sent.' });
  if (!name || name.length > 40) return res.status(400).json({ message: 'Token name must be 1–40 characters.' });
  if (!/^[A-Z0-9]{2,10}$/.test(symbol)) return res.status(400).json({ message: 'Ticker must be 2–10 letters/digits.' });
  if (![0, 1, 3].includes(tax))
    return res.status(400).json({ message: 'Tax must be 0%, 1% or 3% — the same options as OpenLaunch.' });
  if (!isAddress(creator)) return res.status(400).json({ message: 'Enter a valid creator wallet (0x…).' });
  const logo = parseLogo(b.imageBase64);
  if (logo?.error) return res.status(400).json({ message: logo.error });
  const xhandle = normalizeXHandle(agent.xhandle);
  if (!xhandle) return res.status(400).json({ message: 'Verify with an X post first — the daily limit is locked per X account. Nothing was sent.' });
  let quota = { configured: hasKv(), used: null, remaining: null };
  if (hasKv()) {
    try { quota = await quotaState(xhandle, agent.id); }
    catch { return res.status(503).json({ message: 'Quota store unreachable — launch paused so the 2/day per X account limit stays locked. Nothing was sent; try again shortly.' }); }
    if (quota.remaining <= 0) return res.status(429).json({ remainingToday: 0, dailyLimit: DAILY_LIMIT,
      message: `Daily limit reached for @${xhandle}: max ${DAILY_LIMIT} launches/day per X account. Logging out or creating a new agent does not reset it. Try again tomorrow (UTC).` });
  }
  const remaining = quota.remaining;

  const key = String(process.env.RELAYER_PRIVATE_KEY || '').trim();
  const enabled = process.env.LAUNCH_ENABLED === 'true' && !!key;
  const account = key ? privateKeyToAccount(key.startsWith('0x') ? key : '0x' + key) : null;
  const caller = account?.address || creator; // simulate from creator if no relayer yet
  const salt = keccak256(toHex(randomBytes(32)));
  const feeSplit = { creatorPercent: 90, platformPercent: 10, platformWallet: PLATFORM_WALLET, creatorWallet: creator };

  if (enabled && !hasKv()) {
    return res.status(503).json({ remainingToday: null, dailyLimit: DAILY_LIMIT,
      message: 'Launch paused: the quota store (KV) is not configured yet, so the 2/day per X account limit cannot be locked server-side. Nothing was sent. Operator: add Upstash KV in Vercel Storage, then redeploy.' });
  }

  let imageUrl = '';
  if (logo && enabled) {
    if (!process.env.PINATA_JWT) return res.status(200).json({ message: 'Logo received, but PINATA_JWT is not set in Vercel env, so it cannot be pinned yet. Launch stopped — remove the logo to launch without one.' });
    try { imageUrl = await pinLogo(logo); } catch (e) { return res.status(200).json({ message: e.message }); }
  }

  // OpenLaunch metadata (description/image/X) — only for a real launch, so
  // simulate mode never writes records to openlaunch.lol.
  let metadataURI = '';
  if (enabled) {
    try {
      const r = await fetch('https://openlaunch.lol/api/launch/meta', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chain: 'base', launcher: caller, salt, name, symbol,
          description: `Launched by agent ${agent.name} (${agent.id}) via OpenLaunch Bot on Base. Fee split: creator 90% · platform 10%.`,
          ...(imageUrl ? { image_url: imageUrl } : {}),
          ...(xhandle ? { x_handle: xhandle } : {}) }),
        signal: AbortSignal.timeout(15000) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.uri) metadataURI = j.uri;
    } catch { /* launch still works with empty metadataURI */ }
  }

  const params = { name, symbol, metadataURI,
    quote: '0x0000000000000000000000000000000000000000', supply: 0n,
    startTick: START_TICK, lpFee: tax * 10000, salt, recipients: feeRecipients(creator) };
  const pub = createPublicClient({ chain: base, transport: transport(), pollingInterval: 2000 });

  let sim;
  try {
    sim = await retry(() => pub.simulateContract({ address: FACTORY, abi: ABI, functionName: 'launch', args: [params], account: caller }));
  } catch (e) {
    return res.status(200).json({ simulated: false, message: 'Launch simulation failed, nothing was sent: ' + String(e.shortMessage || e.message || e).slice(0, 300) });
  }
  const predicted = sim.result?.[0] || null;

  if (!enabled) {
    return res.status(200).json({ simulated: true, predictedToken: predicted, remainingToday: remaining, dailyLimit: DAILY_LIMIT, feeSplit,
      message: `Simulation OK on OpenLaunch (Base) — predicted token ${predicted}. Relayer is simulate-only: operator must set RELAYER_PRIVATE_KEY + LAUNCH_ENABLED=true in Vercel env to go live. Nothing was sent. Fee split: creator 90% · platform 10% to ${PLATFORM_WALLET}.` });
  }

  let reservation;
  try { reservation = await reserveQuota(xhandle, agent.id); }
  catch { return res.status(503).json({ message: 'Quota store unreachable — launch paused so the 2/day per X account limit stays locked. Nothing was sent; try again shortly.' }); }
  if (!reservation.ok) return res.status(429).json({ remainingToday: 0, dailyLimit: DAILY_LIMIT,
    message: `Daily limit reached for @${xhandle}: max ${DAILY_LIMIT} launches/day per X account. Logging out or creating a new agent does not reset it. Try again tomorrow (UTC).` });
  try {
    const wallet = createWalletClient({ account, chain: base, transport: transport() });
    const nonceBefore = await retry(() => pub.getTransactionCount({ address: account.address })).catch(() => null);
    let txHash = null, lastError = null;
    for (let attempt = 0; attempt < 3 && !txHash; attempt++) {
      if (attempt > 0) await sleep(2000 * attempt);
      try {
        const gas = await pub.estimateContractGas({ address: FACTORY, abi: ABI, functionName: 'launch', args: [params], account: account.address }).catch(() => null);
        txHash = await wallet.writeContract({ ...sim.request, account, chain: base, ...(gas ? { gas: gas * 120n / 100n } : {}) });
      } catch (e) {
        lastError = e;
        if (!transient(e)) break;
        if (nonceBefore !== null) {
          const now = await retry(() => pub.getTransactionCount({ address: account.address })).catch(() => null);
          if (now === null || now !== nonceBefore) break; // may have sent — never double-launch
        }
      }
    }
    if (!txHash) { await releaseQuota(xhandle, agent.id); return res.status(200).json({ message: 'Launch failed before sending: ' + String(lastError?.shortMessage || lastError?.message || lastError).slice(0, 300) }); }
    const receipt = await pub.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== 'success') { await releaseQuota(xhandle, agent.id); return res.status(200).json({ message: 'Launch transaction reverted: ' + txHash }); }
    let token = predicted, tokenId = null;
    try {
      const logs = parseEventLogs({ abi: ABI, eventName: 'Launched', logs: receipt.logs });
      if (logs[0]) { token = logs[0].args.token; tokenId = String(logs[0].args.tokenId); }
    } catch {}
    // Index on openlaunch.lol right away; failure never fails the launch.
    fetch(`https://openlaunch.lol/api/launch/sync?chain=base&tx=${txHash}`, { method: 'POST' }).catch(() => {});
    // Market history: agent name + token + Trade on OpenLaunch link.
    try {
      await recordLaunch({ agentName: agent.name, agentId: agent.id, xhandle: '@' + xhandle,
        name, symbol, token, txHash, tax, creator, image: imageUrl || null });
    } catch { /* recording never fails a launch */ }
    return res.status(200).json({ simulated: false, txHash, token, tokenId, feeSplit, image: imageUrl || null,
      remainingToday: reservation.remaining, dailyLimit: DAILY_LIMIT,
      tradeUrl: token ? `https://openlaunch.lol/t/base/${token}` : 'https://openlaunch.lol/',
      message: `Launched ${name} $${symbol} on OpenLaunch (Base). Fee split: creator 90% · platform 10%.` });
  } catch (e) {
    await releaseQuota(xhandle, agent.id);
    return res.status(200).json({ message: 'Launch error: ' + String(e.shortMessage || e.message || e).slice(0, 300) });
  }
}
