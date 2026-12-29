const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { createLiveUpdates, stampPage } = require("../src/lib/live-updates");

function request(method, path, user = { id: 1 }) {
  return { method, path, session: { user } };
}

function response(statusCode = 200) {
  const res = new EventEmitter();
  return Object.assign(res, {
    statusCode, locals: {}, sent: [],
    set() {}, flushHeaders() {},
    status(code) { this.statusCode = code; return this; },
    write(text) { this.sent.push(text); },
    end() { this.ended = true; },
  });
}

test("a saved change reaches every connected browser, until it disconnects", () => {
  const live = createLiveUpdates();
  const first = response();
  const second = response();
  live.stream(request("GET", "/live/events"), first);
  live.stream(request("GET", "/live/events"), second);
  second.emit("close");

  const res = response(302);
  live.middleware(request("POST", "/tables"), res, () => {});
  res.end();

  assert.ok(res.ended);
  assert.equal(first.sent.at(-1), `data: ${live.version()}\n\n`);
  assert.equal(second.sent.length, 1);
  first.emit("close");
});

test("reads, failed saves, login and anonymous requests publish nothing", () => {
  const live = createLiveUpdates();
  const before = live.version();
  for (const [req, status] of [
    [request("GET", "/tables"), 200],
    [request("POST", "/tables/orders/1/items"), 400],
    [request("POST", "/login"), 302],
    [request("POST", "/tables", null), 302],
  ]) {
    const res = response(status);
    live.middleware(req, res, () => {});
    res.end();
  }
  assert.equal(live.version(), before);
});

test("the stream requires a session", () => {
  const res = response();
  createLiveUpdates().stream(request("GET", "/live/events", null), res);
  assert.equal(res.statusCode, 401);
});

test("the page fingerprint ignores the version and flash messages", () => {
  const page = (version, flash, content) =>
    stampPage(`<body data-live-version="${version}" data-live-hash="__LIVE_HASH__"><!--live:ignore-->${flash}<!--/live:ignore-->${content}`);
  const hash = (html) => html.match(/data-live-hash="(\w+)"/)[1];
  assert.equal(hash(page("a-1", "Conta criada.", "x")), hash(page("a-2", "", "x")));
  assert.notEqual(hash(page("a-1", "", "x")), hash(page("a-1", "", "y")));
});
