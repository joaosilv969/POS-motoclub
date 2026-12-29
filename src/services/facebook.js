const fs = require("fs");
const path = require("path");
const { renderTemplate } = require("./email");

const GRAPH_URL = "https://graph.facebook.com";
const DEFAULT_API_VERSION = "v27.0";
const REQUEST_TIMEOUT_MS = 30000;
const CHECK_INTERVAL_MS = 5 * 60 * 1000;
const MAX_AUTOMATIC_ATTEMPTS = 3;

// Facebook accepts photos up to 4 MB and does not accept webp.
const MAX_PHOTO_BYTES = 4 * 1000 * 1000;
const PHOTO_TYPES = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png" };

const DEFAULT_MESSAGE =
  "🎉 Hoje é dia de festa no {{clube}}!\n\nParabéns, {{nome}}! Desejamos-te um excelente aniversário e muitos quilómetros pela frente. 🏍️";

const PLACEHOLDERS = [
  { key: "nome", description: "Nome do sócio" },
  { key: "primeiro_nome", description: "Primeiro nome do sócio" },
  { key: "clube", description: "Nome da aplicação / clube" },
];

// Facebook answered and refused the request, so nothing was published.
class FacebookApiError extends Error {}

function localNow(date, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return { isoDate: `${parts.year}-${parts.month}-${parts.day}`, year: Number(parts.year), hour: Number(parts.hour) };
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

// Birthdays on 29 February are celebrated on the 28th in non-leap years.
function birthdayInYear(birthIso, year) {
  const monthDay = String(birthIso).slice(5, 10);
  return `${year}-${monthDay === "02-29" && !isLeapYear(year) ? "02-28" : monthDay}`;
}

function daysUntilBirthday(birthIso, todayIso) {
  const today = Date.parse(todayIso);
  const year = Number(todayIso.slice(0, 4));
  let next = Date.parse(birthdayInYear(birthIso, year));
  if (next < today) {
    next = Date.parse(birthdayInYear(birthIso, year + 1));
  }
  return Math.round((next - today) / 86400000);
}

function createFacebookService({
  pool,
  uploadDir,
  appName,
  fetchImpl = fetch,
  now = () => new Date(),
  timeZone = process.env.APP_TIMEZONE || "Europe/Lisbon",
}) {
  let running = false;

  async function getSettings() {
    const [[row]] = await pool.execute("SELECT * FROM facebook_settings WHERE id = 1");
    const settings = row || {};
    return {
      page_id: settings.page_id || "",
      page_access_token: settings.page_access_token || "",
      api_version: settings.api_version || DEFAULT_API_VERSION,
      birthday_enabled: Boolean(settings.birthday_enabled),
      birthday_hour: settings.birthday_hour ?? 9,
      birthday_include_photo: settings.birthday_include_photo === undefined || Boolean(settings.birthday_include_photo),
      birthday_message: settings.birthday_message || DEFAULT_MESSAGE,
    };
  }

  async function saveSettings(patch) {
    const columns = Object.keys(patch);
    await pool.execute(
      `INSERT INTO facebook_settings (id, ${columns.join(", ")})
       VALUES (1, ${columns.map(() => "?").join(", ")})
       ON DUPLICATE KEY UPDATE ${columns.map((column) => `${column} = VALUES(${column})`).join(", ")}`,
      columns.map((column) => patch[column]),
    );
  }

  function isConfigured(settings) {
    return Boolean(settings.page_id && settings.page_access_token);
  }

  function buildMessage(template, member) {
    const name = String(member.name || "").trim();
    return renderTemplate(template, { nome: name, primeiro_nome: name.split(/\s+/)[0], clube: appName() });
  }

  async function request(settings, endpoint, options = {}) {
    const response = await fetchImpl(`${GRAPH_URL}/${settings.api_version}/${endpoint}`, {
      ...options,
      headers: { Authorization: `Bearer ${settings.page_access_token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const data = await response.json().catch(() => null);
    if (data && data.error) {
      const code = data.error.code ? ` (código ${data.error.code})` : "";
      throw new FacebookApiError(`${data.error.message || "Pedido recusado pelo Facebook"}${code}`);
    }
    if (!response.ok || !data) {
      throw new Error(`Resposta inesperada do Facebook (HTTP ${response.status}).`);
    }
    return data;
  }

  async function testConnection() {
    const settings = await getSettings();
    if (!isConfigured(settings)) {
      throw new Error("Indique o ID da página e o token de acesso.");
    }
    // With a Page token "me" is the Page itself; with a user token it is the person.
    const account = await request(settings, "me?fields=id,name");
    if (String(account.id) !== settings.page_id) {
      throw new Error(`O token pertence a "${account.name}" (${account.id}) e não à página indicada. Use o token da página.`);
    }
    return account.name;
  }

  async function loadPhoto(fileName) {
    const type = PHOTO_TYPES[path.extname(fileName || "").toLowerCase()];
    if (!type) {
      return null;
    }
    const buffer = await fs.promises.readFile(path.join(uploadDir, path.basename(fileName))).catch(() => null);
    return buffer && buffer.length <= MAX_PHOTO_BYTES ? { blob: new Blob([buffer], { type }), name: path.basename(fileName) } : null;
  }

  async function publish(settings, member) {
    const message = buildMessage(settings.birthday_message, member);
    const photo = settings.birthday_include_photo ? await loadPhoto(member.photo_file) : null;
    const body = new FormData();
    if (photo) {
      body.append("caption", message);
      body.append("source", photo.blob, photo.name);
    } else {
      body.append("message", message);
    }
    const data = await request(settings, `${settings.page_id}/${photo ? "photos" : "feed"}`, { method: "POST", body });
    return data.post_id || data.id || null;
  }

  // Reserves the member/year row before posting. Returns false when it is already published or not retryable.
  async function claim(memberId, year, manual) {
    const [inserted] = await pool.execute(
      "INSERT IGNORE INTO facebook_birthday_posts (member_id, post_year) VALUES (?, ?)",
      [memberId, year],
    );
    if (inserted.affectedRows === 1) {
      return true;
    }
    // Uncertain posts may already be on the page, so only a person can decide to repeat them.
    const retryable = manual
      ? "(status IN ('failed', 'uncertain') OR (status = 'publishing' AND updated_at < NOW() - INTERVAL 10 MINUTE))"
      : `(status = 'failed' AND attempts < ${MAX_AUTOMATIC_ATTEMPTS})`;
    const [updated] = await pool.execute(
      `UPDATE facebook_birthday_posts SET status = 'publishing', attempts = attempts + 1, error_message = NULL
       WHERE member_id = ? AND post_year = ? AND ${retryable}`,
      [memberId, year],
    );
    return updated.affectedRows === 1;
  }

  async function publishBirthday(settings, member, year, { manual = false } = {}) {
    if (!(await claim(member.id, year, manual))) {
      return { status: "skipped" };
    }
    let result;
    try {
      result = { status: "published", postId: await publish(settings, member), message: null };
    } catch (error) {
      result = {
        status: error instanceof FacebookApiError ? "failed" : "uncertain",
        postId: null,
        message: String(error.message).slice(0, 500),
      };
      console.error(`Erro ao publicar aniversário no Facebook (sócio ${member.id}):`, error.message);
    }
    await pool.execute(
      "UPDATE facebook_birthday_posts SET status = ?, facebook_post_id = ?, error_message = ? WHERE member_id = ? AND post_year = ?",
      [result.status, result.postId, result.message, member.id, year],
    );
    return result;
  }

  async function upcomingBirthdays(days = 30) {
    const today = localNow(now(), timeZone);
    const [members] = await pool.execute(
      `SELECT m.id, m.member_number, m.name, m.photo_file, m.facebook_consent,
         DATE_FORMAT(m.birth_date, '%Y-%m-%d') AS birth_iso, p.status AS post_status
       FROM members m
       LEFT JOIN facebook_birthday_posts p ON p.member_id = m.id AND p.post_year = ?
       WHERE m.active = 1 AND m.birth_date IS NOT NULL`,
      [today.year],
    );
    return members
      .map((member) => ({ ...member, days_until: daysUntilBirthday(member.birth_iso, today.isoDate) }))
      .filter((member) => member.days_until <= days)
      .sort((a, b) => a.days_until - b.days_until || a.name.localeCompare(b.name, "pt"));
  }

  async function publishMember(memberId) {
    const settings = await getSettings();
    if (!isConfigured(settings)) {
      return { status: "not-configured" };
    }
    const member = (await upcomingBirthdays(0)).find((item) => item.id === memberId && item.facebook_consent);
    if (!member) {
      return { status: "not-eligible" };
    }
    return publishBirthday(settings, member, localNow(now(), timeZone).year, { manual: true });
  }

  async function runDue() {
    if (running) {
      return;
    }
    running = true;
    try {
      const settings = await getSettings();
      const today = localNow(now(), timeZone);
      if (!settings.birthday_enabled || !isConfigured(settings) || today.hour < settings.birthday_hour) {
        return;
      }
      for (const member of await upcomingBirthdays(0)) {
        if (member.facebook_consent) {
          await publishBirthday(settings, member, today.year);
        }
      }
    } finally {
      running = false;
    }
  }

  async function recentPosts() {
    const [posts] = await pool.execute(
      `SELECT p.*, m.name FROM facebook_birthday_posts p
       JOIN members m ON m.id = p.member_id
       ORDER BY p.updated_at DESC, p.id DESC LIMIT 20`,
    );
    return posts;
  }

  function startScheduler() {
    const check = () => runDue().catch((error) => console.error("Erro ao verificar aniversários:", error));
    check();
    setInterval(check, CHECK_INTERVAL_MS).unref();
  }

  return {
    getSettings,
    isConfigured,
    preview: (settings) => buildMessage(settings.birthday_message, { name: "Sócio Exemplo" }),
    publishMember,
    recentPosts,
    runDue,
    saveSettings,
    startScheduler,
    testConnection,
    upcomingBirthdays,
  };
}

module.exports = { DEFAULT_API_VERSION, PLACEHOLDERS, birthdayInYear, createFacebookService, daysUntilBirthday, localNow };
