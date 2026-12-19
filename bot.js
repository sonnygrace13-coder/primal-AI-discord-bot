// Primal AI — Discord bot (gateway). Replies to @mentions and in ticket channels.
// Extras (all optional, turned on by env vars): reads image/screenshot attachments,
// web search + reading links (Browserbase), and owner mode.

const { Client, GatewayIntentBits, Partials, Events } = require("discord.js");
const {
  TICKET_GREETING,
  buildSystemPrompt,
  buildToolList,
  stripThink,
  splitMessage,
  isTicketChannel,
  shouldRespond,
  buildGroqMessages,
  buildImageContent
} = require("./lib");

const TOKEN = (process.env.DISCORD_TOKEN || "").trim();
const GROQ_API_KEY = (process.env.GROQ_API_KEY || "").trim();
const GROQ_MODEL = (process.env.GROQ_MODEL || "openai/gpt-oss-120b").trim();
const VISION_MODEL = (process.env.MODEL_VISION || "qwen/qwen3.6-27b").trim();
const BROWSERBASE_API_KEY = (process.env.BROWSERBASE_API_KEY || "").trim(); // optional: web search + read links
const OWNER_DISCORD_ID = (process.env.OWNER_DISCORD_ID || "").trim();        // optional: owner mode by user ID (most secure)
const OWNER_USERNAME = (process.env.OWNER_USERNAME || "rzmanz").trim().toLowerCase(); // owner mode by Discord @username
const OWNER_NAME = (process.env.OWNER_NAME || process.env.OWNER_USERNAME || "rzmanz").trim(); // name shown when asked who the owner is
const WEBSITE_URL = (process.env.WEBSITE_URL || "https://primal-ai.vercel.app").trim();
const TICKET_CATEGORY_ID = (process.env.TICKET_CATEGORY_ID || "").trim();    // optional: ticket help
const CONTEXT_MESSAGES = 8;

if (!TOKEN) { console.error("Missing DISCORD_TOKEN."); process.exit(1); }
if (!GROQ_API_KEY) { console.error("Missing GROQ_API_KEY."); process.exit(1); }

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
  partials: [Partials.Channel]
});

// ---- Web helpers (Browserbase) ----
async function browserbaseSearch(query) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch("https://api.browserbase.com/v1/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-BB-API-Key": BROWSERBASE_API_KEY },
      body: JSON.stringify({ query: String(query || "").slice(0, 400), numResults: 6, mode: "fast" }),
      signal: controller.signal
    });
    if (!res.ok) return "Web search is unavailable right now.";
    const d = await res.json();
    const results = Array.isArray(d.results) ? d.results : [];
    if (!results.length) return "No results found.";
    return results.slice(0, 6)
      .map((r, i) => (i + 1) + ". " + (r.title || "") + " (" + (r.url || "") + ")\n" + String(r.description || r.content || "").slice(0, 400))
      .join("\n\n").slice(0, 6000);
  } catch (_) { return "The web search timed out."; } finally { clearTimeout(timer); }
}

async function browserbaseFetch(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const target = String(url || "").trim();
    if (!/^https?:\/\//i.test(target)) return "That isn't a valid web link (it should start with http).";
    const res = await fetch("https://api.browserbase.com/v1/fetch", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-BB-API-Key": BROWSERBASE_API_KEY },
      body: JSON.stringify({ url: target.slice(0, 2000), format: "markdown" }),
      signal: controller.signal
    });
    if (!res.ok) return res.status === 429 ? "That page is too busy to read right now." : "That page couldn't be read.";
    const d = await res.json();
    const content = typeof d.content === "string" ? d.content : "";
    if (!content.trim()) return "That page had no readable text (it may be a PDF, image, or need a login).";
    return ("Here is the content of " + target + ":\n\n" + content).slice(0, 12000);
  } catch (_) { return "Reading that page timed out."; } finally { clearTimeout(timer); }
}

// ---- Groq (with optional tool-calling loop) ----
async function callGroqOnce(payload) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + GROQ_API_KEY },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    return { ok: res.ok, status: res.status, data: res.ok ? await res.json() : null };
  } catch (_) {
    return { ok: false, status: 0, data: null };
  } finally { clearTimeout(timer); }
}

function groqErrorText(status) {
  if (status === 429) return "I'm getting a lot of questions right now \u2014 give me a few seconds and try again.";
  if (status === 401 || status === 403) return "My AI key isn't working (ask the owner to check GROQ_API_KEY).";
  if (status === 0) return "That took too long \u2014 please try again.";
  return "Something went wrong reaching the AI. Please try again in a moment.";
}

async function askGroq(messages, model, tools) {
  const convo = messages.slice();
  const MAX_ROUNDS = tools ? 3 : 1;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const allowTools = Boolean(tools) && round < MAX_ROUNDS - 1;
    const payload = { model, messages: convo, temperature: 0.6 };
    if (allowTools) { payload.tools = tools; payload.tool_choice = "auto"; }
    const r = await callGroqOnce(payload);
    if (!r.ok) return groqErrorText(r.status);
    const msg = r.data && r.data.choices && r.data.choices[0] && r.data.choices[0].message;
    if (!msg) return "Sorry, I couldn't come up with an answer for that one.";
    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    if (allowTools && toolCalls.length) {
      convo.push({ role: "assistant", content: msg.content || "", tool_calls: toolCalls });
      for (const tc of toolCalls) {
        const name = tc.function && tc.function.name;
        let args = {};
        try { args = JSON.parse((tc.function && tc.function.arguments) || "{}") || {}; } catch (_) { args = {}; }
        let result = "Done.";
        if (name === "web_search") result = args.query ? await browserbaseSearch(args.query) : "No query given.";
        else if (name === "read_url") result = args.url ? await browserbaseFetch(args.url) : "No URL given.";
        else result = "Unknown tool.";
        convo.push({ role: "tool", tool_call_id: tc.id, content: result });
      }
      continue;
    }
    return stripThink(msg.content || "") || "Sorry, I couldn't come up with an answer for that one.";
  }
  return "Sorry, I couldn't finish that one \u2014 try asking again.";
}

// ---- Discord helpers ----
async function gatherHistory(channel, botId, uptoMessageId) {
  try {
    const fetched = await channel.messages.fetch({ limit: CONTEXT_MESSAGES + 1, before: uptoMessageId });
    return Array.from(fetched.values()).reverse()
      .filter((m) => typeof m.content === "string" && m.content.trim())
      .map((m) => ({ role: m.author && m.author.id === botId ? "assistant" : "user", content: m.content.slice(0, 1500) }));
  } catch (_) { return []; }
}

function imageUrlsFrom(message) {
  const urls = [];
  try {
    message.attachments.forEach((a) => {
      const ct = (a.contentType || "").toLowerCase();
      const name = (a.name || "").toLowerCase();
      if (ct.startsWith("image/") || /\.(png|jpe?g|gif|webp)$/.test(name)) urls.push(a.url);
    });
  } catch (_) { /* ignore */ }
  return urls;
}

async function reply(channel, text) {
  for (const part of splitMessage(text, 2000)) {
    try { await channel.send(part); } catch (_) { /* ignore */ }
  }
}

client.once(Events.ClientReady, (c) => {
  console.log("Primal AI is online as " + c.user.tag);
  if (BROWSERBASE_API_KEY) console.log("Web search + read-links: ON");
  if (OWNER_DISCORD_ID || OWNER_USERNAME) console.log("Owner mode: ON for " + (OWNER_DISCORD_ID ? ("id " + OWNER_DISCORD_ID) : ("@" + OWNER_USERNAME)));
});

client.on(Events.ChannelCreate, async (channel) => {
  try {
    if (!TICKET_CATEGORY_ID) return;
    if (!isTicketChannel(channel, TICKET_CATEGORY_ID)) return;
    setTimeout(() => { reply(channel, TICKET_GREETING); }, 1500);
  } catch (_) { /* ignore */ }
});

client.on(Events.MessageCreate, async (message) => {
  try {
    const botId = client.user.id;
    const mentionedBotIds = new Set(message.mentions.users.map((u) => u.id));
    if (!shouldRespond({
      authorIsBot: message.author.bot, botId, mentionedBotIds,
      channel: message.channel, ticketCategoryId: TICKET_CATEGORY_ID, repliesInTickets: true
    })) return;

    const authorName = String(message.author.username || "").toLowerCase();
    const isOwner =
      (Boolean(OWNER_DISCORD_ID) && message.author.id === OWNER_DISCORD_ID) ||
      (Boolean(OWNER_USERNAME) && authorName === OWNER_USERNAME);
    let userText = String(message.content || "").replace(new RegExp("<@!?" + botId + ">", "g"), "").trim();

    const images = imageUrlsFrom(message);
    if (!userText) userText = images.length ? "What's in this image?" : "Hi!";

    try { await message.channel.sendTyping(); } catch (_) { /* ignore */ }

    const sysContent = buildSystemPrompt(WEBSITE_URL, isOwner, OWNER_NAME);
    const history = await gatherHistory(message.channel, botId, message.id);
    const base = buildGroqMessages(history, CONTEXT_MESSAGES, sysContent);

    let answer;
    if (images.length) {
      // Vision path: read the image(s). No tools on this path.
      base.push({ role: "user", content: buildImageContent(userText, images) });
      answer = await askGroq(base, VISION_MODEL, null);
    } else {
      base.push({ role: "user", content: userText });
      const tools = buildToolList(Boolean(BROWSERBASE_API_KEY), false);
      answer = await askGroq(base, GROQ_MODEL, tools);
    }
    await reply(message.channel, answer);
  } catch (err) {
    console.error("message handler error:", err);
  }
});

client.login(TOKEN);
