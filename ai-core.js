// The bots' brain. Shared by Vercel (api/sample.js) and Cloudflare
// (functions/api/sample.js and worker.js), so both work the same way.
//
// Settings (Environment Variables / Secrets on Vercel or Cloudflare):
//   GROQ_API_KEY       Groq key (free tier, has daily limits)
//   ANTHROPIC_API_KEY  Claude key from console.anthropic.com (paid, cheap)
//   AI_PROVIDER        "auto" (default): Groq first, Claude when Groq is out or failing
//                      "claude": Claude only      "groq": Groq only
//   CLAUDE_MODEL       default claude-haiku-5-5   (cheapest, fine for chatting)
//   CLAUDE_MODEL_SMART used for "Smartest" bots, default claude-sonnet-5-5
//
// Groq and Anthropic retire model names now and then. If bots stop
// answering, check Vercel/Cloudflare logs and update the names below
// (Groq: console.groq.com/docs/deprecations, Claude: docs.claude.com).

// Groq's free plan gives EACH model its own daily allowance (about 200K
// tokens/day each). So instead of stopping when one model runs out, the bots
// move down this list to the next free model. Override with GROQ_MODELS
// (comma-separated) if Groq adds or retires models.
const GROQ_CHAIN_QUICK = ["openai/gpt-oss-20b", "qwen/qwen3.8-27b", "openai/gpt-oss-120b", "llama-3.1-8b-instant", "llama-3.3-70b-versatile"];
const GROQ_CHAIN_SMART = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "llama-3.3-70b-versatile", "openai/gpt-oss-20b", "llama-3.1-8b-instant"];

// Models that said "limit reached" or "not available" are skipped for a while
// (best effort: remembered while this server instance stays warm).
const resting = new Map(); // model -> until (ms)
function restUntil(status, headers) {
  if (status === 429) {
    const ra = Number(headers && headers.get && headers.get("retry-after"));
    return Date.now() + (Number.isFinite(ra) && ra > 0 ? Math.min(ra, 6 * 3600) * 1000 : 10 * 60000);
  }
  return Date.now() + 6 * 3600000; // model missing / not allowed on this plan
}

async function askGroqModel(env, model, prompt, maxTokens) {
  const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.GROQ_API_KEY}` },
    body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], temperature: 0.9, max_tokens: maxTokens }),
  });
  if (!r.ok) return { ok: false, status: r.status, headers: r.headers, detail: (await r.text().catch(() => "")).slice(0, 300) };
  const data = await r.json();
  const c = data && data.choices && data.choices[0];
  // Some models (qwen) may "think out loud" in <think> tags first; drop that.
  const text = String((c && c.message && c.message.content) || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  return { ok: true, text, truncated: !!c && c.finish_reason === "length", model };
}

async function askGroq(env, prompt, tier, maxTokens) {
  const custom = String(env.GROQ_MODELS || "").split(",").map((m) => m.trim()).filter(Boolean);
  const chain = custom.length ? custom : (tier === "complex" ? GROQ_CHAIN_SMART : GROQ_CHAIN_QUICK);
  let last = { ok: false, status: 502, detail: "no Groq model available" };
  for (const model of chain) {
    if ((resting.get(model) || 0) > Date.now()) continue;
    last = await askGroqModel(env, model, prompt, maxTokens);
    if (last.ok) return last;
    // Out of quota, or this model isn't available: rest it and try the next one.
    if (last.status === 429 || last.status === 404 || last.status === 400 || last.status === 403) {
      resting.set(model, restUntil(last.status, last.headers));
      console.error("groq model resting", model, last.status, last.detail);
      continue;
    }
    return last; // a real error (network, 5xx): don't burn the other models
  }
  return last;
}

async function askClaude(env, prompt, tier, maxTokens) {
  const quick = env.CLAUDE_MODEL || "claude-haiku-5-5";
  const model = tier === "complex" ? (env.CLAUDE_MODEL_SMART || "claude-sonnet-5-5") : quick;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({ model, max_tokens: maxTokens, temperature: 0.9, messages: [{ role: "user", content: prompt }] }),
  });
  if (!r.ok) return { ok: false, status: r.status, detail: (await r.text().catch(() => "")).slice(0, 300) };
  const data = await r.json();
  const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim();
  return { ok: true, text, truncated: data.stop_reason === "max_tokens" };
}

// Returns { status, body } for the caller to send back.
async function answer(env, body) {
  const { prompt, modelTier } = body || {};
  if (!prompt || typeof prompt !== "string") return { status: 400, body: { error: "Missing prompt" } };
  if (prompt.length > 24000) return { status: 413, body: { error: "Prompt too long" } };
  const maxTokens = Math.min(3000, Math.max(60, Number(body.maxTokens) || 400));
  // A bot can ask for one brain (set per bot in the app); the site setting
  // AI_PROVIDER decides when the bot says "auto".
  const asked = ["groq", "claude"].includes(body.provider) ? body.provider : null;
  const mode = (asked || env.AI_PROVIDER || "auto").toLowerCase();
  // The picked brain goes first; the other one is the backup if it fails.
  const order = mode === "claude" ? ["claude", "groq"] : mode === "groq" ? ["groq", "claude"] : ["groq", "claude"];
  const usable = order.filter((p) => (p === "groq" ? env.GROQ_API_KEY : env.ANTHROPIC_API_KEY));
  if (!usable.length) return { status: 500, body: { error: "No AI key set. Add GROQ_API_KEY or ANTHROPIC_API_KEY in the hosting settings." } };

  let last = null;
  for (const p of usable) {
    try {
      last = p === "groq" ? await askGroq(env, prompt, modelTier, maxTokens) : await askClaude(env, prompt, modelTier, maxTokens);
    } catch (e) {
      last = { ok: false, status: 502, detail: String(e) };
    }
    if (last.ok) return { status: 200, body: { text: last.text, truncated: last.truncated, provider: p, model: last.model || undefined } };
    console.error(`${p} error`, last.status, last.detail);
  }
  return { status: last && last.status === 429 ? 429 : 502, body: { error: "AI request failed" } };
}

module.exports = { answer };
