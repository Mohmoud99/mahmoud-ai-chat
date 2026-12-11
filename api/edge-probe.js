// Gone. This was a one-off diagnostic: it checked whether Microsoft Edge's
// read-aloud WebSocket was reachable from this deployment. Answer: no (403).
// Speech is served by /api/tts. Nothing here is part of the app.

module.exports = function handler(req, res) {
  res.statusCode = 410;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end("gone");
};
