// OpenLaunch Bot X verification — fail-closed, server-side (EL audit
// 2026-12-30, same standard as Montra Agent). The post behind the link is
// actually READ (X oEmbed + FxTwitter + VxTwitter; every reader that
// succeeds must agree) and must contain the agent name, id, code and the
// @OpenLaunchBot tag, authored by the handle in the link. A link to
// someone else's post, a mismatched code, or an unreadable post is never
// verified on URL format alone.
//
// The agent identity (id+code) is bound in KV to the first verified X
// handle: the same id regenerated with a NEW code is a new agent and
// binds fresh, but the same id+code from a different X account is
// rejected (the code is public in the verification post, so anyone could
// copy the line). Fail-closed without KV.
import { createHash } from 'node:crypto';
import { hasKv } from './_quota.js';

const kvCfg = () => ({
  url: String(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/$/, ''),
  token: String(process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim(),
});
async function kvCmd(...args) {
  const { url, token } = kvCfg();
  const r = await fetch(url, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(args), signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('KV ' + r.status);
  return j.result;
}

const X_LINK_RE = /^https:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,25})(?:[/?#].*)?$/;
export function parseXLink(xLink) {
  const m = X_LINK_RE.exec(String(xLink || '').trim());
  return m ? { handle: m[1], postId: m[2] } : null;
}
const decodeEntities = s => String(s || '')
  .replace(/&quot;/g, '"').replace(/&#0?34;/g, '"').replace(/&apos;/g, "'").replace(/&#0?39;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const normText = s => decodeEntities(s).replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Pure check, exported for tests. Returns list of problems (empty = match).
export function checkPostText(text, { agentName, agentId, agentCode }) {
  const t = normText(text);
  const problems = [];
  if (!new RegExp('(^|[^A-Za-z0-9-])' + escRe(agentId) + '([^A-Za-z0-9-]|$)').test(t)) problems.push('agent id not in post');
  if (!new RegExp('(^|[^A-Za-z0-9-])' + escRe(agentCode) + '([^A-Za-z0-9-]|$)').test(t)) problems.push('agent code not in post');
  if (!t.toLowerCase().includes(String(agentName).trim().toLowerCase())) problems.push('agent name not in post');
  if (!/@OpenLaunchBot(?![A-Za-z0-9_])/i.test(t)) problems.push('@OpenLaunchBot tag not in post');
  return problems;
}
async function fetchJson(url, ms = 8000) {
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'user-agent': 'OpenLaunchBotVerify/1.0 (+https://openlaunchbot.lol)' } });
    if (!r.ok) return null;
    return await r.json().catch(() => null);
  } catch { return null; } finally { clearTimeout(to); }
}
async function readXPost(handle, postId) {
  const readers = [
    (async () => {
      const j = await fetchJson('https://publish.twitter.com/oembed?omit_script=true&url=' + encodeURIComponent(`https://twitter.com/${handle}/status/${postId}`));
      if (!j || !j.html) return null;
      const author = /x\.com\/([A-Za-z0-9_]{1,15})/.exec(j.author_url || '');
      const text = normText(String(j.html).replace(/<[^>]*>/g, ' '));
      return author && text ? { source: 'x-oembed', handle: author[1], text } : null;
    })(),
    (async () => {
      const j = await fetchJson(`https://api.fxtwitter.com/status/${postId}`);
      const tw = j && j.tweet;
      return tw && tw.author && tw.text ? { source: 'fxtwitter', handle: tw.author.screen_name, text: normText(tw.text) } : null;
    })(),
    (async () => {
      const j = await fetchJson(`https://api.vxtwitter.com/${encodeURIComponent(handle)}/status/${postId}`);
      return j && j.user_screen_name && j.text ? { source: 'vxtwitter', handle: j.user_screen_name, text: normText(j.text) } : null;
    })(),
  ];
  return (await Promise.all(readers)).filter(Boolean);
}
export class VerifyError extends Error { constructor(message, code) { super(message); this.code = code; } }
export async function verifyXPost({ xLink, agentName, agentId, agentCode }) {
  const parsed = parseXLink(xLink);
  if (!parsed) throw new VerifyError('Paste a valid X post link (https://x.com/yourhandle/status/...). Not verified.');
  const reads = await readXPost(parsed.handle, parsed.postId);
  if (!reads.length) throw new VerifyError('Could not read that X post, so it cannot be verified. Check the link is a public post and try again. Not verified.');
  for (const r of reads) {
    if (String(r.handle).toLowerCase() !== parsed.handle.toLowerCase())
      throw new VerifyError(`That post was written by @${r.handle}, not @${parsed.handle}. Not verified.`);
    const problems = checkPostText(r.text, { agentName, agentId, agentCode });
    if (problems.length)
      throw new VerifyError('That X post does not match this agent (' + problems.join(', ') + '). Post the exact verification text for this agent, then paste that post link. Not verified.');
  }
  return { handle: reads[0].handle, postId: parsed.postId, sources: reads.map(r => r.source) };
}
const boundElsewhere = () => new VerifyError(
  'This agent line is already verified with a different X account. Create a new agent line (steps 1-2 above) and verify that one instead — your creator wallet unlocks as soon as the new agent verifies. Not verified.',
  'agent_bound_other_x');
export async function bindAgent(agentId, agentCode, xHandle) {
  if (!hasKv()) throw new VerifyError('Verification storage is not configured yet. Not verified.');
  const handle = String(xHandle).toLowerCase();
  const codeHash = createHash('sha256').update(agentCode).digest('hex');
  const key = 'olb:bind:v1:' + agentId + ':' + codeHash;
  await kvCmd('SET', key, JSON.stringify({ handle, codeHash }), 'NX');
  let bound = null;
  try { bound = JSON.parse(await kvCmd('GET', key) || 'null'); } catch {}
  if (!bound || bound.handle !== handle) throw boundElsewhere();
  return bound;
}
export async function verifyAndBindAgent({ xLink, agentName, agentId, agentCode }) {
  const v = await verifyXPost({ xLink, agentName, agentId, agentCode });
  await bindAgent(agentId, agentCode, v.handle);
  return v;
}
export function validAgentLine(agentName, agentId, agentCode) {
  const bad = v => { const s = String(v || '').toUpperCase().replace(/^OLB-/, ''); return s === 'XXXXXX' || s === 'ABC123' || s === 'XYZ789' || /^(.)\1{5}$/.test(s); };
  return !!String(agentName || '').trim()
    && /^OLB-[A-Za-z0-9-]{3,}$/.test(agentId || '')
    && /^OLB-[A-Za-z0-9-]{3,}$/.test(agentCode || '')
    && !bad(agentId) && !bad(agentCode);
}
