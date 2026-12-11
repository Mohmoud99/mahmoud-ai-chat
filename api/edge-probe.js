// Temporary diagnostic: can this deployment reach Microsoft Edge's read-aloud
// WebSocket and get Arabic audio back? Fixed synthetic text, nothing stored.
// GET /api/edge-probe?voice=ar-EG-SalmaNeural

const WebSocket = require("ws");
const crypto = require("crypto");

const TRUSTED = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CHROMIUM = "130.0.2849.68";
const URL_BASE = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";
const TEXT = "أهلاً بيك يا صاحبي، إزيك النهاردة؟";

function secMsGec() {
  const winEpoch = 11644473600n;
  let ticks = BigInt(Math.floor(Date.now() / 1000)) + winEpoch;
  ticks = ticks - (ticks % 300n);
  ticks = ticks * 10000000n;
  return crypto.createHash("sha256").update(ticks.toString() + TRUSTED, "ascii").digest("hex").toUpperCase();
}

function rid() {
  return crypto.randomUUID().replace(/-/g, "").toUpperCase();
}

function attempt(voice, useHeaderGec) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const gec = secMsGec();
    const url = URL_BASE + "?TrustedClientToken=" + TRUSTED + "&ConnectionId=" + rid() +
      (useHeaderGec ? "" : "&Sec-MS-GEC=" + gec + "&Sec-MS-GEC-Version=1-" + CHROMIUM);
    const headers = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + CHROMIUM + " Safari/537.36 Edg/" + CHROMIUM,
      "Accept-Encoding": "gzip, deflate, br",
      "Accept-Language": "en-US,en;q=0.9",
      "Pragma": "no-cache",
      "Cache-Control": "no-cache"
    };
    if (useHeaderGec) {
      headers["Sec-MS-GEC"] = gec;
      headers["Sec-MS-GEC-Version"] = "1-" + CHROMIUM;
    }
    let bytes = 0;
    let first = null;
    let settled = false;
    const finish = (o) => {
      if (settled) return;
      settled = true;
      resolve(Object.assign({ voice, useHeaderGec, ms: Date.now() - t0, bytes, firstAudioMs: first, node: process.version }, o));
      try { ws.close(); } catch (e) {}
    };
    const ws = new WebSocket(url, { headers, handshakeTimeout: 9000 });
    const timer = setTimeout(() => finish({ stage: "timeout" }), 20000);
    ws.on("open", () => {
      const ts = new Date().toISOString();
      ws.send("X-Timestamp:" + ts + "\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n" +
        JSON.stringify({ context: { synthesis: { audio: { metadataoptions: { sentenceBoundaryEnabled: "false", wordBoundaryEnabled: "false" }, outputFormat: "audio-24khz-48kbitrate-mono-mp3" } } } }));
      const ssml = '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ar-EG"><voice name="' + voice + '"><prosody rate="0%" pitch="0%">' + TEXT + "</prosody></voice></speak>";
      ws.send("X-RequestId:" + rid() + "\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:" + ts + "\r\nPath:ssml\r\n\r\n" + ssml);
    });
    ws.on("message", (data, isBinary) => {
      if (!isBinary) {
        const s = data.toString();
        if (s.indexOf("Path:turn.end") >= 0) { clearTimeout(timer); finish({ stage: "done" }); }
        return;
      }
      const buf = Buffer.from(data);
      const sep = buf.indexOf("\r\n\r\n");
      const head = buf.slice(0, sep).toString();
      if (head.indexOf("Path:audio") >= 0) {
        const audio = buf.slice(sep + 4);
        if (audio.length) { if (first === null) first = Date.now() - t0; bytes += audio.length; }
      }
    });
    ws.on("unexpected-response", (req, res) => { clearTimeout(timer); finish({ stage: "unexpected-response", status: res.statusCode }); });
    ws.on("error", (e) => { clearTimeout(timer); finish({ stage: "error", error: String((e && e.message) || e) }); });
    ws.on("close", (code, reason) => { clearTimeout(timer); finish({ stage: "closed", code, reason: String(reason || "") }); });
  });
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const u = new URL(req.url, "http://local");
  const voice = u.searchParams.get("voice") === "ar-EG-ShakirNeural" ? "ar-EG-ShakirNeural" : "ar-EG-SalmaNeural";
  const mode = u.searchParams.get("mode");
  const runs = [];
  if (mode === "header") {
    runs.push(await attempt(voice, true));
  } else if (mode === "both") {
    runs.push(await attempt(voice, false));
    runs.push(await attempt(voice, true));
  } else {
    runs.push(await attempt(voice, false));
  }
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ ok: runs.some(r => r.bytes > 0), runs }, null, 1));
};
