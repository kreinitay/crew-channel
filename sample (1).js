// Cloudflare Pages version of api/sample.js (same job: talk to Groq with the
// secret key). Set GROQ_API_KEY in Cloudflare: Settings → Variables and Secrets.
export async function onRequestPost({ request, env }) {
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
  const origin = request.headers.get("origin") || request.headers.get("referer") || "";
  let host = ""; try { host = new URL(origin).host; } catch (e) {}
  if (!host || host !== new URL(request.url).host) return json({ error: "This endpoint only works from the Crew Channel site." }, 403);
  let body = {}; try { body = await request.json(); } catch (e) {}
  const { prompt, modelTier } = body;
  if (!prompt || typeof prompt !== "string") return json({ error: "Missing prompt" }, 400);
  if (prompt.length > 16000) return json({ error: "Prompt too long" }, 413);
  if (!env.GROQ_API_KEY) return json({ error: "Server is missing GROQ_API_KEY" }, 500);
  const model = modelTier === "complex" ? "openai/gpt-oss-120b" : "openai/gpt-oss-20b";
  try {
    const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.GROQ_API_KEY}` },
      body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], temperature: 0.9, max_tokens: 400 }),
    });
    if (!r.ok) { console.error("Groq error", r.status, (await r.text()).slice(0, 300)); return json({ error: "AI request failed" }, r.status === 429 ? 429 : 502); }
    const data = await r.json();
    return json({ text: data?.choices?.[0]?.message?.content || "", truncated: data?.choices?.[0]?.finish_reason === "length" });
  } catch (e) { return json({ error: "AI request failed" }, 502); }
}
