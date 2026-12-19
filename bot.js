// Primal AI — Discord bot (gateway). Replies when @mentioned, and helps inside ticket channels.
// Runs 24/7 on a host like Railway. Reads its secrets from environment variables.

const {
  Client,
  GatewayIntentBits,
  Partials,
  Events
} = require("discord.js");
const {
  TICKET_GREETING,
  buildSystemPrompt,
  stripThink,
  splitMessage,
  isTicketChannel,
  shouldRespond,
  buildGroqMessages
} = require("./lib");

const TOKEN = (process.env.DISCORD_TOKEN || "").trim();
const GROQ_API_KEY = (process.env.GROQ_API_KEY || "").trim();
const GROQ_MODEL = (process.env.GROQ_MODEL || "openai/gpt-oss-120b").trim();
const TICKET_CATEGORY_ID = (process.env.TICKET_CATEGORY_ID || "").trim(); // optional
const WEBSITE_URL = (process.env.WEBSITE_URL || "https://primal-ai.vercel.app").trim();
const CONTEXT_MESSAGES = 8;
const SYSTEM_CONTENT = buildSystemPrompt(WEBSITE_URL);

if (!TOKEN) {
  console.error("Missing DISCORD_TOKEN. Add it in your host's environment variables.");
  process.exit(1);
}
if (!GROQ_API_KEY) {
  console.error("Missing GROQ_API_KEY. Add it in your host's environment variables.");
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ],
  partials: [Partials.Channel]
});

// Ask Groq for a reply, keeping the Primal AI identity. Returns a string.
async function askGroq(messages) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + GROQ_API_KEY
      },
      body: JSON.stringify({ model: GROQ_MODEL, messages, temperature: 0.6 }),
      signal: controller.signal
    });
    if (!res.ok) {
      if (res.status === 429) return "I'm getting a lot of questions right now \u2014 give me a few seconds and try again.";
      if (res.status === 401 || res.status === 403) return "My AI key isn't working (ask the owner to check GROQ_API_KEY).";
      return "Something went wrong reaching the AI. Please try again in a moment.";
    }
    const data = await res.json();
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    const reply = stripThink(content || "");
    return reply || "Sorry, I couldn't come up with an answer for that one.";
  } catch (_) {
    return "That took too long \u2014 please try again.";
  } finally {
    clearTimeout(timer);
  }
}

// Pull a little recent context from the channel so the bot understands the conversation.
async function gatherHistory(channel, botId, uptoMessageId) {
  try {
    const fetched = await channel.messages.fetch({ limit: CONTEXT_MESSAGES + 1, before: uptoMessageId });
    const ordered = Array.from(fetched.values()).reverse();
    return ordered
      .filter((m) => typeof m.content === "string" && m.content.trim())
      .map((m) => ({
        role: m.author && m.author.id === botId ? "assistant" : "user",
        content: m.content.slice(0, 1500)
      }));
  } catch (_) {
    return [];
  }
}

async function reply(channel, text) {
  const parts = splitMessage(text, 2000);
  for (const part of parts) {
    try { await channel.send(part); } catch (_) { /* ignore a failed send */ }
  }
}

client.once(Events.ClientReady, (c) => {
  console.log("Primal AI is online as " + c.user.tag);
});

// Greet people when a new ticket channel opens (if a ticket category is configured).
client.on(Events.ChannelCreate, async (channel) => {
  try {
    if (!TICKET_CATEGORY_ID) return;
    if (!isTicketChannel(channel, TICKET_CATEGORY_ID)) return;
    // small delay so the ticket system can post its own first message first
    setTimeout(() => { reply(channel, TICKET_GREETING); }, 1500);
  } catch (_) { /* ignore */ }
});

client.on(Events.MessageCreate, async (message) => {
  try {
    const botId = client.user.id;
    const mentionedBotIds = new Set(message.mentions.users.map((u) => u.id));
    const decide = shouldRespond({
      authorIsBot: message.author.bot,
      botId,
      mentionedBotIds,
      channel: message.channel,
      ticketCategoryId: TICKET_CATEGORY_ID,
      repliesInTickets: true
    });
    if (!decide) return;

    // Clean the user's text (strip the bot mention so it isn't read as part of the question).
    let userText = String(message.content || "");
    userText = userText.replace(new RegExp("<@!?" + botId + ">", "g"), "").trim();
    if (!userText) userText = "Hi!";

    try { await message.channel.sendTyping(); } catch (_) { /* ignore */ }

    const history = await gatherHistory(message.channel, botId, message.id);
    const messages = buildGroqMessages([...history, { role: "user", content: userText }], CONTEXT_MESSAGES, SYSTEM_CONTENT);
    const answer = await askGroq(messages);
    await reply(message.channel, answer);
  } catch (err) {
    console.error("message handler error:", err);
  }
});

client.login(TOKEN);
