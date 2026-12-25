// GET /api/status — OpenLaunch Bot relayer status, public read-only.
// Safe by design: returns only booleans, the relayer's PUBLIC address and
// its Base ETH balance. Never returns any secret or env value.
import { createPublicClient, fallback, formatEther, http } from 'viem';
import { base } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';

const FACTORY = '0x815542E8b392389A1389E22E588E4B62A67Ade72';
const PLATFORM_WALLET = '0x3bd4559900db4006275879ae40a1454fe1319f34';

function transport() {
  const urls = [process.env.BASE_RPC_URL, 'https://base-rpc.publicnode.com',
    'https://base.llamarpc.com', 'https://mainnet.base.org']
    .filter((u, i, a) => u && a.indexOf(u) === i);
  return fallback(urls.map(u => http(u, { batch: false, retryCount: 2, retryDelay: 800, timeout: 15000 })),
    { rank: false, retryCount: 1, retryDelay: 800 });
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });
  res.setHeader('cache-control', 'no-store');

  const key = String(process.env.RELAYER_PRIVATE_KEY || '').trim();
  const launchEnabled = process.env.LAUNCH_ENABLED === 'true';
  let relayer = null, keyValid = false;
  if (key) {
    try {
      relayer = privateKeyToAccount(key.startsWith('0x') ? key : '0x' + key).address;
      keyValid = true;
    } catch { keyValid = false; }
  }

  let balanceEth = null, blockNumber = null, rpcOk = false;
  try {
    const pub = createPublicClient({ chain: base, transport: transport() });
    blockNumber = Number(await pub.getBlockNumber());
    rpcOk = true;
    if (relayer) balanceEth = formatEther(await pub.getBalance({ address: relayer }));
  } catch { rpcOk = false; }

  const live = launchEnabled && keyValid;
  return res.status(200).json({
    ok: true,
    chain: 'base',
    chainId: base.id,
    factory: FACTORY,
    platformWallet: PLATFORM_WALLET,
    feeSplit: { creatorPercent: 90, platformPercent: 10 },
    dailyLimitPerXAccount: 2,
    quotaLock: 'per-x-account',
    quotaFailClosedWithoutKv: true,
    relayerConfigured: !!key,
    relayerKeyValid: keyValid,
    relayer,
    relayerBalanceEth: balanceEth,
    launchEnabled,
    mode: live ? 'live' : 'simulate-only',
    pinataConfigured: !!String(process.env.PINATA_JWT || '').trim(),
    kvConfigured: !!((process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL) &&
      (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN)),
    rpcOk,
    blockNumber,
  });
}
