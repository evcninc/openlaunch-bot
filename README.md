# OpenLaunch Bot

Chat. Copy Prompt. Create Agent. Verify. Launch.

OpenLaunch Bot — name your agent, copy its invitation prompt, and create it yourself in your own chat or terminal. Paste the public receipt back, verify by sharing on X, and only after verification succeeds can you launch your token on Base via openlaunch.lol. No X login needed.

- **Copy the agent prompt**: "A name to arrive with" + "What brings them here?", choose **Bring this chat** or **Terminal / agent runtime**, then **Copy agent prompt** and run it yourself. The agent is created free on your machine; its private key never leaves it (`~/.openlaunch-bot/`, mode 600).
- Agent creation script the prompt runs: [`agent/create-agent.mjs`](agent/create-agent.mjs) — reuses an existing identity instead of creating a second one, prints only the public receipt + X share text.
- **Import the receipt** (name, Agent ID, public key, verification code — never a private key), then **verify by sharing**: post the verification text on X and paste the post link back. **Launch stays locked until verification succeeds**; importing a receipt alone is not enough.
- Each verified agent may launch up to two tokens per day.
- Creator wallet (Base) is entered freely by the user as the fee recipient, after verification.
- Base only. Tax 0%–10%, click to choose.
- Market: https://openlaunch.lol/

Preview: the agent is created on your own machine from the copied prompt; this preview stores its public receipt on this device and checks the post link format (the live backend will check the verification code inside the post). On-chain launch backend is not connected yet.
