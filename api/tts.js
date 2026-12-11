// Arabic text-to-speech relay: one reply in, MP3 audio out.
// Stateless: no storage, no logging of text or tokens, no provider keys involved.
// Signed-in only: the caller must present a Firebase ID token, verified with Google.
// Upstream is Google's public translate_tts voice (tl=ar); long text is split because
// that endpoint refuses long queries, then the MP3s are joined.

const UPSTREAM = "https://translate.google.com/translate_tts";
const LOOKUP = "https://identitytoolkit.googleapis.com/v1/accounts:lookup";
// Public Firebase web key (ships in the client bundle anyway); env var wins if set.
const FIREBASE_KEY = process.env.FIREBASE_API_KEY || "AIzaSyC6UIkyiy-E8BsVEkGpNZlFPWILgZyGezI";
const MAX_CHARS = 1800;
const CHUNK = 180;
const MAX_CHUNKS = 12;
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WINDOW = 20;
const hits = new Map();

function rateOk(uid) {
  const now = Date.now();
  const list = (hits.get(uid) || []).filter(function (t) { return now - t < WINDOW_MS; });
  if (list.length >= MAX_PER_WINDOW) { hits.set(uid, list); return false; }
  list.push(now);
  hits.set(uid, list);
  if (hits.size > 500) {
    hits.forEach(function (v, k) {
      const live = v.filter(function (t) { return now - t < WINDOW_MS; });
      if (!live.length) hits.delete(k); else hits.set(k, live);
    });
  }
  return true;
}

function chunkText(text) {
  const clean = String(text).replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const words = clean.split(" ");
  const out = [];
  let cur = "";
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= CHUNK) cur = cur + " " + w;
    else { out.push(cur); cur = w; }
    while (cur.length > CHUNK) { out.push(cur.slice(0, CHUNK)); cur = cur.slice(CHUNK); }
  }
  if (cur) out.push(cur);
  return out.filter(function (s) { return s.trim().length > 0; });
}

async function verifyToken(req) {
  const raw = String(req.headers["authorization"] || "");
  const m = raw.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  try {
    const r = await fetch(LOOKUP + "?key=" + encodeURIComponent(FIREBASE_KEY), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idToken: m[1] })
    });
    if (!r.ok) return null;
    const j = await r.json();
    const u = j && j.users && j.users[0];
    return u && u.localId ? u.localId : null;
  } catch (e) {
    return null;
  }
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
    res.setHeader("Allow", "POST, OPTIONS");
    return res.end("method not allowed");
  }

  const uid = await verifyToken(req);
  if (!uid) {
    res.statusCode = 401;
    return res.end("sign in first");
  }
  if (!rateOk(uid)) {
    res.statusCode = 429;
    res.setHeader("Retry-After", "600");
    return res.end("too many requests");
  }

  let text = "";
  try {
    let body = req.body;
    if (typeof body === "string") body = JSON.parse(body || "{}");
    text = (body && body.text) || "";
  } catch (e) {
    res.statusCode = 400;
    return res.end("bad request");
  }

  text = String(text).slice(0, MAX_CHARS);
  const chunks = chunkText(text);
  if (!chunks.length) {
    res.statusCode = 400;
    return res.end("no text");
  }
  if (chunks.length > MAX_CHUNKS) {
    res.statusCode = 413;
    return res.end("text too long");
  }

  const parts = [];
  for (let i = 0; i < chunks.length; i++) {
    const url = UPSTREAM + "?ie=UTF-8&client=tw-ob&tl=ar&q=" + encodeURIComponent(chunks[i]);
    let r;
    try {
      r = await fetch(url, {
        headers: {
          "user-agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36",
          "accept": "*/*"
        }
      });
    } catch (e) {
      res.statusCode = 502;
      return res.end("upstream unreachable");
    }
    if (!r.ok) {
      res.statusCode = 502;
      return res.end("upstream " + r.status);
    }
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length) {
      res.statusCode = 502;
      return res.end("empty audio");
    }
    parts.push(buf);
  }

  const out = Buffer.concat(parts);
  res.statusCode = 200;
  res.setHeader("Content-Type", "audio/mpeg");
  res.setHeader("Content-Length", String(out.length));
  return res.end(out);
};
