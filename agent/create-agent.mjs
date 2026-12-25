#!/usr/bin/env node
// OpenLaunch Bot — create your free agent identity locally.
// The private key never leaves this machine. Only the printed receipt
// (name, Agent ID, public key, verification code) is pasted back to the site.
import { generateKeyPairSync, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback = '') {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const name = (arg('name', process.env.OPENLAUNCH_AGENT_NAME || '')).trim().replace(/\s+/g, ' ');
const purpose = (arg('purpose', process.env.OPENLAUNCH_AGENT_PURPOSE || '')).trim().replace(/\s+/g, ' ');
if (!/^[A-Za-z0-9 _-]{2,32}$/.test(name) || /^(agent|visitor|user|test)$/i.test(name)) {
  console.error('Give your agent a real name first: node create-agent.mjs --name "Moon Agent" --purpose "Launch on Base"');
  process.exit(1);
}

const dir = join(homedir(), '.openlaunch-bot');
const metaPath = join(dir, 'agent.json');
mkdirSync(dir, { recursive: true, mode: 0o700 });

let meta;
if (existsSync(metaPath)) {
  // Reuse the existing identity — never silently create a second agent.
  meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  if (meta.name !== name) {
    console.error(`An OpenLaunch Bot agent already exists here: "${meta.name}" (${meta.agentId}). Reusing it.`);
  }
} else {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicDer = publicKey.export({ type: 'spki', format: 'der' });
  const fingerprint = createHash('sha256').update(publicDer).digest('hex').toUpperCase();
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const code = [...randomBytes(6)].map((b) => alphabet[b % alphabet.length]).join('');
  meta = {
    type: 'openlaunch-bot-agent',
    name,
    purpose,
    agentId: 'OLB-' + fingerprint.slice(0, 10),
    publicKey: publicDer.toString('base64'),
    verificationCode: 'OLB-VERIFY-' + code,
    createdAt: new Date().toISOString(),
  };
  const keyPath = join(dir, 'agent.private.pem');
  writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  chmodSync(keyPath, 0o600);
  writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n', { mode: 0o600 });
  console.error(`Agent "${name}" created. Private key stays local at ${keyPath} — never share it.`);
}

const receipt = {
  type: meta.type,
  name: meta.name,
  purpose: meta.purpose || purpose,
  agentId: meta.agentId,
  publicKey: meta.publicKey,
  verificationCode: meta.verificationCode,
};
console.log('--- OPENLAUNCH BOT AGENT RECEIPT (paste this back on the site) ---');
console.log(JSON.stringify(receipt, null, 2));
console.log('--- X SHARE TEXT ---');
console.log(`I just created my free agent "${meta.name}" (${meta.agentId}) on OpenLaunch Bot 🤖\nVerification code: ${meta.verificationCode}\nChat. Create agent. Launch on Base via openlaunch.lol`);
console.error('Next: paste the receipt back on OpenLaunch Bot, share the post on X, paste the post link there. Launch unlocks only after that verification succeeds.');
