// Arabic text-to-speech relay: reply text in, MP3 audio out.
// Stateless: nothing is stored, nothing is logged, no keys and no accounts involved.
// Upstream is Google's public translate_tts voice (tl=ar); text is split into short
// pieces because that endpoint refuses long queries, then the MP3s are joined.

const UPSTREAM = "https://translate.google.com/translate_tts";
const MAX_CHARS = 1800;
const CHUNK = 180;
const MAX_CHUNKS = 12;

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

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("X-Robots-Tag", "noindex");

  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "POST, GET, OPTIONS");
    res.statusCode = 204;
    return res.end();
  }

  let text = "";
  try {
    if (req.method === "POST") {
      let body = req.body;
      if (typeof body === "string") body = JSON.parse(body || "{}");
      text = (body && body.text) || "";
    } else if (req.method === "GET") {
      const u = new URL(req.url, "http://local");
      text = u.searchParams.get("text") || "";
    } else {
      res.statusCode = 405;
      res.setHeader("Allow", "POST, GET, OPTIONS");
      return res.end("method not allowed");
    }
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
