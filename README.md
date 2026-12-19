# Primal AI — Discord Bot

Puts Primal AI into your Discord server. It:
- Replies when someone **@mentions** it in any channel it can see.
- Greets and helps inside **ticket channels** (when you tell it your ticket category).
- Uses the **same Groq key** as your website, and keeps the Primal AI identity.

It needs to run 24/7, so it lives on a small host (not your Vercel site). Steps below.

---

## Part 1 — Make the bot on Discord (about 5 min)

1. Go to **discord.com/developers/applications** and click **New Application**. Name it **Primal AI**.
2. On the left, click **Bot**.
3. Click **Reset Token**, then **Copy** the token. This is secret — treat it like a password. You'll paste it into your host later (step 3), **not** into GitHub.
4. Scroll down to **Privileged Gateway Intents** and turn **ON**:
   - **MESSAGE CONTENT INTENT** (required — lets it read messages)
5. (Optional) Set a profile picture for the bot here too.

## Part 2 — Add the bot to your server

1. On the left, click **OAuth2** → **URL Generator**.
2. Under **Scopes**, check **bot**.
3. Under **Bot Permissions**, check: **View Channels**, **Send Messages**, **Read Message History**.
4. Copy the URL at the bottom, open it in your browser, pick your server, and click **Authorize**.
5. The bot now shows in your server (offline until you finish Part 3).

## Part 3 — Host it so it's always on (Railway)

1. Put this folder on GitHub (a new repo, e.g. `Primal-AI-Discord-Bot`). Don't include a `.env` file with real keys.
2. Go to **railway.app**, sign in with GitHub, and click **New Project** → **Deploy from GitHub repo** → pick the bot repo.
3. In the project, open **Variables** and add:
   - `DISCORD_TOKEN` = the token from Part 1
   - `GROQ_API_KEY` = your Groq key (same one your website uses)
   - `GROQ_MODEL` = `openai/gpt-oss-120b` (optional; use `openai/gpt-oss-20b` for faster/cheaper)
   - `TICKET_CATEGORY_ID` = your ticket category ID (optional — see below)
4. Railway installs everything and runs `npm start` on its own. When the logs say **"Primal AI is online"**, it's working.

### Finding your ticket category ID (optional)
1. In Discord: **User Settings → Advanced → Developer Mode** → turn ON.
2. Right-click the **category** that holds your ticket channels → **Copy ID**.
3. Paste it as `TICKET_CATEGORY_ID` in Railway.

If you leave `TICKET_CATEGORY_ID` blank, the bot still helps in channels whose name starts with `ticket-`, `support-`, or `help-`, and still replies to @mentions everywhere.

---

## How to use it
- In any channel: type `@Primal AI how do I center a div?` and it replies.
- In a ticket: it greets the person and answers their questions automatically. A human can still step in anytime.

## Extra powers (optional — match your website)

These are off until you add the matching variable in Railway, except image reading and owner mode which work out of the box.

- **Reads screenshots/images** — someone posts a code-error screenshot and the bot reads it. Works automatically (uses your Groq key + a vision model). No setup.
- **Web search + reading links** — add `BROWSERBASE_API_KEY` (the same key as your website) in Railway. Then the bot can look things up online and open links people paste.
- **Owner mode** — by default the Discord user **@rzmanz** is treated as the owner (the bot does whatever they ask and calls them KING). To change the owner, set `OWNER_USERNAME` to a different @username, or `OWNER_DISCORD_ID` to a user ID (more secure). Everyone else gets normal coding help.

What does **not** carry over from the website (no Discord equivalent): accounts/sign-in, paid plans, voice calls, and themes/fonts.

## Honest notes
- **Hosting isn't truly free forever.** Railway gives a small starting credit, then it's about $5/month for a little bot like this. Other hosts (Render, Fly.io) have free tiers but they're fiddly and often "sleep," which a Discord bot can't do. If you have a computer that stays on, you can also run it there with `npm install` then `npm start`.
- **It uses your Groq quota** — every reply is a Groq request, same as your website.
- Keep your `DISCORD_TOKEN` and `GROQ_API_KEY` in the host's Variables only — never in GitHub. If a token ever leaks, click **Reset Token** in the Developer Portal.
- The bot reads recent messages in a channel for context so its answers make sense in a conversation.
