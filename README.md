# OpenLaunch Bot

Chat. Copy Prompt. Create Agent. Verify. Launch.

OpenLaunch Bot — name your agent, copy its invitation prompt, and create it yourself in your own chat or terminal. Paste the public receipt back, verify by sharing on X, and only after verification succeeds can you launch your token on Base via openlaunch.lol. No X login needed.

- **Copy the agent prompt**: "A name to arrive with" + "What brings them here?", choose **Bring this chat** or **Terminal / agent runtime**, then **Copy agent prompt** and run it yourself. The agent is created free on your machine; its private key never leaves it (`~/.openlaunch-bot/`, mode 600).
- Agent creation script the prompt runs: [`agent/create-agent.mjs`](agent/create-agent.mjs) — reuses an existing identity instead of creating a second one, prints only the public receipt + X share text.
- **Import the receipt** (name, Agent ID, public key, verification code — never a private key), then **verify by sharing**: post the verification text on X and paste the post link back. **Launch stays locked until verification succeeds**; importing a receipt alone is not enough.
- **Limit locked per X account: 2 launches/day.** Counted server-side by verified X handle (and agent id), so logging out, creating a new agent, or switching browser with the same X account does not reset the allowance.
- **Free launch, no gas fee for the user**: agent creation and launching are free; the relayer covers the Base gas.
- Creator wallet (Base) is entered freely by the user as the fee recipient, after verification.
- Base only. Trading fee 0% / 1% / 3% — choose what traders pay on each buy and sell. 0% platform fee.
- Market: https://openlaunch.lol/
- X: https://x.com/OpenLaunchBot
- OpenLaunch X: https://x.com/openlaunch_lol
- Built by [@nix_Bitcoin](https://x.com/nix_Bitcoin)
- Token: **OpenLaunch Bot $OLB — Coming Soon**. No contract address has been released yet; beware of imitations.

Preview: the agent is created on your own machine from the copied prompt; this preview stores its public receipt on this device and checks the post link format (the live backend will check the verification code inside the post). On-chain launch backend is not connected yet.

## Relayer backend (Base · OpenLaunch)

- `api/launch.js` (Vercel function, viem): verified agent → simulate → broadcast to the canonical OpenLaunch factory on Base `0x815542E8b392389A1389E22E588E4B62A67Ade72`, quote ETH, supply 1B, start tick 184200.
- **Fee split fixed on-chain** in the locker recipients: **creator 90% (9000 bps)** to the creator wallet entered in the bot, **platform 10% (1000 bps)** to `0x3bd4559900db4006275879ae40a1454fe1319f34`. Tax (lpFee) is click-chosen 0% / 1% / 3% — exactly the same options as OpenLaunch.
- Limit 2 launches/day **per X account**, hard-locked in Upstash KV (`api/_quota.js`, atomic reserve; `GET /api/quota?x=@handle` reads today's allowance). Live launch is **fail-closed without KV** — no memory fallback, so the lock cannot be reset by a cold start, logout, or a new agent. logo pinned to IPFS when `PINATA_JWT` is set, metadata posted to openlaunch.lol and the tx synced for indexing after a real launch.
- Env (operator sets in Vercel, never in chat/repo): `RELAYER_PRIVATE_KEY` (hot gas wallet, keep nearly empty), `LAUNCH_ENABLED=true` to broadcast — without both, the backend is simulate-only and sends nothing. Optional: `BASE_RPC_URL`, `PINATA_JWT`. Required for live launch: `KV_REST_API_URL`/`KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN`) from Upstash KV in Vercel Storage.

## Market

- Market tab lists every token launched through OpenLaunch Bot: **agent name** (+ Agent ID / X handle), **token launched** (logo, name, $ticker, CA, fee, time; initials fallback when a token has no logo), real 24h volume, market cap and holders when reported (otherwise "—"), and a **Trade on OpenLaunch** link per token (`openlaunch.lol/t/base/<token>`).
- Tabs: **Top** (Top 5 OpenLaunch, see below), **🎓 Graduated** (live OpenLaunch tokens at **$20,000+ market cap** — OpenLaunch launches straight to a pool, so graduation is the market-cap line, not a bonding-curve migration; sorted by market cap, max 20, via `GET /api/market` `graduated`), and **New** (agent launches, newest first), plus Refresh.
- **Top** shows the live **Top 5 OpenLaunch tokens exactly as https://openlaunch.lol/?sort=volume** — all chains, all-time volume, API order preserved (public OpenLaunch list API `sort=volume&limit=5` via `GET /api/market`, `topOpenLaunch`), each with logo, chain, all-time volume, live market cap (FDV USD), live holders, and Trade on OpenLaunch link. They are featured only — not counted as OpenLaunch Bot agent launches and not shown under New.
- History is recorded server-side on each successful launch (`api/_market.js`, KV list `olb:launches` when KV is configured, else per-instance memory) and read via `GET /api/market`; the browser also keeps a local copy (including the pinned logo URL) so a just-launched token shows immediately, and older local rows backfill their logo from the token's public OpenLaunch page via `GET /api/market?imageFor=<token>`. Empty state is honest until the first agent launch.
