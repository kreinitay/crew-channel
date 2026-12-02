// Cloudflare version of api/sample.js. Keys go in Cloudflare:
// Settings → Variables and Secrets (GROQ_API_KEY and/or ANTHROPIC_API_KEY).
import core from "../../lib/ai-core.js";

export async function onRequestPost({ request, env }) {
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
  const origin = request.headers.get("origin") || request.headers.get("referer") || "";
  let host = "";
  try { host = new URL(origin).host; } catch (e) {}
  if (!host || host !== new URL(request.url).host) return json({ error: "This endpoint only works from the Crew Channel site." }, 403);
  let body = {};
  try { body = await request.json(); } catch (e) {}
  try {
    const out = await core.answer(env, body);
    return json(out.body, out.status);
  } catch (e) {
    return json({ error: "AI request failed" }, 502);
  }
}
