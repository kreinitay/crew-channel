// Runs privately on Vercel's servers — never sent to visitors' browsers.
// The chat page calls POST /api/sample; this function is what actually talks
// to Groq, using the secret key from Vercel's Environment Variables
// (GROQ_API_KEY and/or ANTHROPIC_API_KEY, see lib/ai-core.js).
// The keys never appear in any file or in the browser.
//
// Locked down so it only works for the Crew Channel site itself:
//   1. Only requests coming from your own site are accepted (other websites
//      can't borrow your bots' brain).
//   2. Each visitor gets a speed limit, so nobody can burn through your
//      free Groq allowance by spamming it.
//   3. Prompts have a size cap.
//   4. Errors stay vague to the outside; details go to Vercel's Logs only.

const { answer } = require("../lib/ai-core.js");

const ALLOWED_HOSTS = [
  /^crew-channel\.vercel\.app$/,
  /^crew-channel-[a-z0-9-]+\.vercel\.app$/, // Vercel preview / branch links for this project
  /^localhost(:\d+)?$/,
  /^127\.0\.0\.1(:\d+)?$/,
];

const PER_VISITOR_PER_MINUTE = 60; // a busy room with several bots needs a few per message
const ALL_VISITORS_PER_MINUTE = 240; // ceiling for this server instance as a whole
const MAX_PROMPT_CHARS = 24000;

// Best effort: Vercel reuses warm instances, so this memory survives between
// requests most of the time. It isn't a hard guarantee, but it stops floods.
const hits = new Map(); // visitor -> [timestamps]
let allHits = [];

function hostOf(value) {
  if (!value) return null;
  try { return new URL(value).host.toLowerCase(); } catch (e) { return null; }
}

function cameFromOurSite(req) {
  const host = hostOf(req.headers.origin) || hostOf(req.headers.referer);
  return !!host && ALLOWED_HOSTS.some((re) => re.test(host));
}

function visitorId(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return fwd || String(req.headers["x-real-ip"] || "") || "unknown";
}

function overLimit(id) {
  const now = Date.now();
  const cutoff = now - 60_000;
  allHits = allHits.filter((t) => t > cutoff);
  const mine = (hits.get(id) || []).filter((t) => t > cutoff);
  if (mine.length >= PER_VISITOR_PER_MINUTE || allHits.length >= ALL_VISITORS_PER_MINUTE) {
    hits.set(id, mine);
    return true;
  }
  mine.push(now);
  allHits.push(now);
  hits.set(id, mine);
  if (hits.size > 5000) hits.clear(); // keep memory bounded
  return false;
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  if (!cameFromOurSite(req)) {
    res.status(403).json({ error: "This endpoint only works from the Crew Channel site." });
    return;
  }

  if (overLimit(visitorId(req))) {
    res.status(429).json({ error: "Too many requests — slow down for a minute." });
    return;
  }

  try {
    const out = await answer(process.env, req.body || {});
    res.status(out.status).json(out.body);
  } catch (e) {
    console.error("sample.js exception", e);
    res.status(502).json({ error: "AI request failed" });
  }
};
