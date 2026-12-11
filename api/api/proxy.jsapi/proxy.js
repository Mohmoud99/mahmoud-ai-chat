// Same-origin relay for providers that block browser origins (CORS).
// Stateless: nothing is stored, nothing is logged, no keys are written anywhere.
// Only https targets, only the two API paths the app uses, private/internal hosts refused.

const ALLOWED_PATH = [/(^|\/)chat\/completions\/?$/, /(^|\/)models\/?$/];
const BLOCKED_HOSTNAME = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[?::1\]?|metadata\.)/i;
const BLOCKED_SUFFIX = /\.(local|internal|localhost)$/i;
const MAX_BODY = 3 * 1024 * 1024;
const FORWARD_HEADERS = ["authorization", "content-type", "accept", "http-referer", "x-title"];

function pickHeaders(src) {
  const out = {};
  if (!src || typeof src !== "object") return out;
  const lower = {};
  Object.keys(src).forEach(function (k) {
    if (typeof src[k] === "string" && src[k]) lower[k.toLowerCase()] = src[k];
  });
  FORWARD_HEADERS.forEach(function (k) {
    if (lower[k]) out[k] = lower[k];
  });
  return out;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("X-Robots-Tag", "noindex");
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "POST, OPTIONS");
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ error: "method not allowed" }));
  }

  let payload = req.body;
  if (typeof payload === "string") {
    try { payload = JSON.parse(payload); } catch (e) { payload = null; }
  }
  if (!payload || typeof payload !== "object") {
    res.statusCode = 400;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ error: "bad request body" }));
  }

  let target;
  try { target = new URL(String(payload.url || "")); } catch (e) { target = null; }
  if (!target || target.protocol !== "https:") {
    res.statusCode = 400;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ error: "only https targets" }));
  }
  if (BLOCKED_HOSTNAME.test(target.hostname) || BLOCKED_SUFFIX.test(target.hostname)) {
    res.statusCode = 400;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ error: "host not allowed" }));
  }
  if (!ALLOWED_PATH.some(function (re) { return re.test(target.pathname); })) {
    res.statusCode = 400;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ error: "path not allowed" }));
  }

  const method = String(payload.method || "POST").toUpperCase();
  if (method !== "POST" && method !== "GET") {
    res.statusCode = 400;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ error: "method not allowed" }));
  }

  let body;
  if (method === "POST" && payload.body !== undefined) {
    body = typeof payload.body === "string" ? payload.body : JSON.stringify(payload.body);
    if (body.length > MAX_BODY) {
      res.statusCode = 413;
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ error: "request too large" }));
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, 120000);
  let upstream;
  try {
    upstream = await fetch(target.toString(), {
      method: method,
      headers: pickHeaders(payload.headers),
      body: body,
      signal: controller.signal,
      redirect: "follow"
    });
  } catch (e) {
    clearTimeout(timer);
    res.statusCode = 502;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ error: "upstream unreachable" }));
  }

  res.statusCode = upstream.status;
  const ct = upstream.headers.get("content-type");
  if (ct) res.setHeader("Content-Type", ct);
  res.setHeader("X-Upstream-Status", String(upstream.status));

  try {
    if (upstream.body && typeof upstream.body.getReader === "function") {
      const reader = upstream.body.getReader();
      for (;;) {
        const step = await reader.read();
        if (step.done) break;
        res.write(Buffer.from(step.value));
      }
      res.end();
    } else {
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.end(buf);
    }
  } catch (e) {
    try { res.end(); } catch (e2) {}
  } finally {
    clearTimeout(timer);
  }
};
