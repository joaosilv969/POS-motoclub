const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;

// Counts failed logins per address, in memory. After too many, the address waits until the window ends.
function createLoginLimiter({ maxFailures = MAX_FAILURES, windowMs = WINDOW_MS, now = Date.now } = {}) {
  const attempts = new Map();

  function current(address) {
    const entry = attempts.get(address);
    if (entry && entry.expiresAt <= now()) {
      attempts.delete(address);
      return null;
    }
    return entry || null;
  }

  return {
    isBlocked: (address) => (current(address)?.failures || 0) >= maxFailures,
    // Call before checking the credentials, so that parallel requests are counted too.
    recordAttempt(address) {
      if (attempts.size > 10000) {
        [...attempts.keys()].forEach(current);
      }
      const entry = current(address) || { failures: 0, expiresAt: now() + windowMs };
      entry.failures += 1;
      attempts.set(address, entry);
    },
    reset: (address) => attempts.delete(address),
  };
}

module.exports = { MAX_FAILURES, WINDOW_MS, createLoginLimiter };
