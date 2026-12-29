const crypto = require("crypto");

const HEARTBEAT_MS = 25000;
const CHECK_HEADER = "X-Live-Check";
const IGNORED_PATHS = new Set(["/login", "/logout", "/language"]);
const HASH_PLACEHOLDER = "__LIVE_HASH__";

function isLiveCheck(req) {
  return typeof req.get === "function" && Boolean(req.get(CHECK_HEADER));
}

// Tells every open browser that something was saved. Only a version number is sent:
// each browser then asks for its own page again, with its own permissions.
function createLiveUpdates() {
  const bootId = crypto.randomBytes(6).toString("hex");
  const clients = new Set();
  let counter = 0;

  const version = () => `${bootId}-${counter}`;

  function publish() {
    counter += 1;
    for (const client of clients) {
      client.write(`data: ${version()}\n\n`);
    }
  }

  function middleware(req, res, next) {
    // Read before the page queries the database, so a change made meanwhile is never missed.
    res.locals.liveVersion = version();
    res.locals.liveEnabled = req.method === "GET";

    const isChange = !["GET", "HEAD", "OPTIONS"].includes(req.method) && !IGNORED_PATHS.has(req.path);
    if (isChange && req.session.user) {
      const originalEnd = res.end;
      res.end = function end(...args) {
        res.end = originalEnd;
        if (res.statusCode < 400) {
          publish();
        }
        return originalEnd.apply(this, args);
      };
    }

    next();
  }

  function stream(req, res) {
    if (!req.session.user) {
      return res.status(401).end();
    }

    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      // Nginx must pass each message on immediately.
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    res.write(`retry: 3000\ndata: ${version()}\n\n`);
    clients.add(res);

    const heartbeat = setInterval(() => res.write(": ok\n\n"), HEARTBEAT_MS);
    heartbeat.unref();
    res.on("close", () => {
      clearInterval(heartbeat);
      clients.delete(res);
    });
    return undefined;
  }

  return { middleware, publish, stream, version };
}

// Fingerprint of what the page shows, so browsers only refresh when it really changed.
function stampPage(html) {
  if (!html.includes(HASH_PLACEHOLDER)) {
    return html;
  }
  const content = html
    .replace(/data-live-version="[^"]*"/, "")
    .replace(/<!--live:ignore-->[\s\S]*?<!--\/live:ignore-->/g, "");
  const hash = crypto.createHash("sha1").update(content).digest("hex");
  return html.replace(HASH_PLACEHOLDER, hash);
}

module.exports = { createLiveUpdates, isLiveCheck, stampPage };
