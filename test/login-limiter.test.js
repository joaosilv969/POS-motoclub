const test = require("node:test");
const assert = require("node:assert/strict");

const { createLoginLimiter } = require("../src/lib/login-limiter");

test("blocks an address after too many failures, until the window ends", () => {
  let time = 0;
  const limiter = createLoginLimiter({ maxFailures: 3, windowMs: 1000, now: () => time });
  for (let i = 0; i < 3; i += 1) {
    assert.equal(limiter.isBlocked("a"), false);
    limiter.recordAttempt("a");
  }
  assert.equal(limiter.isBlocked("a"), true);
  assert.equal(limiter.isBlocked("b"), false);
  time = 1000;
  assert.equal(limiter.isBlocked("a"), false);
});

test("a successful login clears the count", () => {
  const limiter = createLoginLimiter({ maxFailures: 1 });
  limiter.recordAttempt("a");
  limiter.reset("a");
  assert.equal(limiter.isBlocked("a"), false);
});
