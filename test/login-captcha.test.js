const test = require("node:test");
const assert = require("node:assert/strict");
const { issueLoginCaptcha, verifyLoginCaptcha, MIN_ELAPSED_MS, MAX_AGE_MS } = require("../src/lib/login-captcha");

test("aceita token correto após o tempo mínimo", () => {
  const session = {};
  const token = issueLoginCaptcha(session, 0);
  assert.equal(verifyLoginCaptcha(session, { captcha_token: token }, MIN_ELAPSED_MS), true);
});

test("token é de uso único", () => {
  const session = {};
  const token = issueLoginCaptcha(session, 0);
  verifyLoginCaptcha(session, { captcha_token: token }, MIN_ELAPSED_MS);
  assert.equal(verifyLoginCaptcha(session, { captcha_token: token }, MIN_ELAPSED_MS), false);
});

test("rejeita token errado, em falta, honeypot preenchido, rápido demais ou expirado", () => {
  const cases = [
    [{ captcha_token: "x" }, MIN_ELAPSED_MS],
    [{}, MIN_ELAPSED_MS],
    [null, MIN_ELAPSED_MS, "website"],
    [null, MIN_ELAPSED_MS - 1],
    [null, MAX_AGE_MS + 1],
  ];
  for (const [body, now, honeypot] of cases) {
    const session = {};
    const token = issueLoginCaptcha(session, 0);
    const payload = body || { captcha_token: token, ...(honeypot ? { website: "spam" } : {}) };
    assert.equal(verifyLoginCaptcha(session, payload, now), false);
  }
});

test("rejeita sem desafio na sessão", () => {
  assert.equal(verifyLoginCaptcha({}, { captcha_token: "abc" }), false);
});
