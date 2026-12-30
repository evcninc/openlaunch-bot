// POST /api/verify — server-side X verification, fail-closed. Reads the
// actual post behind the link and requires agent name + id + code +
// @OpenLaunchBot in its text, authored by the handle in the link; binds
// the agent identity (id+code) to that X account in KV. An unreadable or
// mismatched post is never verified on URL format alone.
import { VerifyError, validAgentLine, verifyAndBindAgent } from './_verify.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  res.setHeader('cache-control', 'no-store');
  const b = req.body || {};
  const agentName = String(b.agentName || '').trim();
  const agentId = String(b.agentId || '').trim().toUpperCase();
  const agentCode = String(b.agentCode || '').trim().toUpperCase();
  const xLink = String(b.xLink || '').trim();
  if (!validAgentLine(agentName, agentId, agentCode))
    return res.status(400).json({ ok: false, verified: false, error: 'Agent line still contains a placeholder. Ask your bot to regenerate it with two different random tags (never XXXXXX). Not verified.' });
  try {
    const v = await verifyAndBindAgent({ xLink, agentName, agentId, agentCode });
    return res.status(200).json({ ok: true, verified: true, xHandle: v.handle, twitter: 'https://x.com/' + v.handle });
  } catch (e) {
    if (e instanceof VerifyError) return res.status(403).json({ ok: false, verified: false, error: e.message, code: e.code || null });
    return res.status(502).json({ ok: false, verified: false, error: 'Verification could not be completed. Not verified — try again.' });
  }
}
