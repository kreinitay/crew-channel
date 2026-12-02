// Only used when Cloudflare runs this site as a Worker ("Import a
// repository"). Serves the site files, and /api/sample for the bots.
import { onRequestPost } from "./functions/api/sample.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/sample") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      return onRequestPost({ request, env });
    }
    return env.ASSETS.fetch(request);
  },
};
