const crypto = require("crypto");

// Tempo mínimo entre abrir a página e submeter (bots submetem instantaneamente).
const MIN_ELAPSED_MS = 1500;
// Validade máxima do desafio.
const MAX_AGE_MS = 15 * 60 * 1000;

function issueLoginCaptcha(session, now = Date.now()) {
  const token = crypto.randomBytes(24).toString("hex");
  session.loginCaptcha = { token, issuedAt: now };
  return token;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function verifyLoginCaptcha(session, body = {}, now = Date.now()) {
  const challenge = session && session.loginCaptcha;

  // Cada desafio só pode ser usado uma vez.
  if (session) {
    delete session.loginCaptcha;
  }

  if (!challenge || !challenge.token) {
    return false;
  }

  // Honeypot: campo invisível que humanos nunca preenchem.
  if (String(body.website || "") !== "") {
    return false;
  }

  if (!safeEqual(body.captcha_token || "", challenge.token)) {
    return false;
  }

  const elapsed = now - Number(challenge.issuedAt);
  return elapsed >= MIN_ELAPSED_MS && elapsed <= MAX_AGE_MS;
}

module.exports = { issueLoginCaptcha, verifyLoginCaptcha, MIN_ELAPSED_MS, MAX_AGE_MS };
