// GET /api/quota?x=@handle&agent=OLB-… — today's allowance for one X
// account (2 launches/day, locked per X account: logout / new agent /
// new browser does not reset it). Public read-only, no secrets.
import { DAILY_LIMIT, hasKv, normalizeXHandle, quotaState } from './_quota.js';

export default async function handler(req, res) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });
  res.setHeader('cache-control', 'no-store');
  const handle = normalizeXHandle(req.query && req.query.x);
  if (!handle) return res.status(400).json({ error: 'x must be a valid X handle' });
  const agentId = String((req.query && req.query.agent) || '');
  try {
    const s = await quotaState(handle, /^OLB-[A-Za-z0-9-]{3,}$/.test(agentId) ? agentId : null);
    return res.status(200).json({ x: '@' + handle, perXAccount: true, ...s });
  } catch {
    return res.status(200).json({ x: '@' + handle, perXAccount: true, configured: hasKv(),
      used: null, remaining: null, dailyLimit: DAILY_LIMIT });
  }
}
