const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const { birthdayInYear, createFacebookService, daysUntilBirthday, localNow } = require("../src/services/facebook");

const BASE_MEMBER = { id: 7, name: "Ana Silva", birth_iso: "1990-07-15", facebook_consent: 1, photo_file: null };

// Minimal in-memory stand-in for the queries used by the service.
function setup({ member = {}, settings = {}, reply, now = "2026-07-15T10:00:00Z" } = {}) {
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "facebook-"));
  const calls = [];
  let post = null;
  const pool = {
    async execute(sql, params = []) {
      if (sql.startsWith("SELECT * FROM facebook_settings")) {
        return [[{ page_id: "123", page_access_token: "tok", birthday_enabled: 1, birthday_hour: 9, ...settings }]];
      }
      if (sql.includes("FROM members m")) return [[{ ...BASE_MEMBER, ...member }]];
      if (sql.startsWith("INSERT IGNORE")) {
        if (post) return [{ affectedRows: 0 }];
        post = { status: "publishing", attempts: 1 };
        return [{ affectedRows: 1 }];
      }
      if (sql.includes("attempts = attempts + 1")) {
        const manual = sql.includes("'uncertain'");
        const allowed = manual ? ["failed", "uncertain"].includes(post.status) : post.status === "failed" && post.attempts < 3;
        if (allowed) post = { status: "publishing", attempts: post.attempts + 1 };
        return [{ affectedRows: allowed ? 1 : 0 }];
      }
      if (sql.startsWith("UPDATE facebook_birthday_posts SET status = ?")) {
        post.status = params[0];
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const service = createFacebookService({
    pool,
    uploadDir,
    appName: () => "Clube",
    now: () => new Date(now),
    timeZone: "Europe/Lisbon",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return reply ? reply() : Response.json({ id: "1", post_id: "123_1" });
    },
  });
  return { calls, service, uploadDir, post: () => post };
}

test("birthday dates handle leap years, year end and Lisbon time", () => {
  assert.equal(birthdayInYear("2000-02-29", 2027), "2027-02-28");
  assert.equal(birthdayInYear("2000-02-29", 2028), "2028-02-29");
  assert.equal(daysUntilBirthday("1980-01-02", "2026-12-30"), 3);
  assert.deepEqual(localNow(new Date("2026-07-14T23:30:00Z"), "Europe/Lisbon"), { isoDate: "2026-07-15", year: 2026, hour: 0 });
});

test("publishes a due birthday only once", async () => {
  const { calls, service, post } = setup();
  await service.runDue();
  await service.runDue();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/123\/feed$/);
  assert.match(calls[0].options.body.get("message"), /Ana Silva/);
  assert.equal(post().status, "published");
});

test("does not publish without consent, when disabled, before the hour or on another day", async () => {
  for (const options of [
    { member: { facebook_consent: 0 } },
    { settings: { birthday_enabled: 0 } },
    { settings: { birthday_hour: 12 } },
    { member: { birth_iso: "1990-07-16" } },
  ]) {
    const { calls, service } = setup(options);
    await service.runDue();
    assert.equal(calls.length, 0);
  }
});

test("uses the photo endpoint for jpg and falls back to text for webp", async () => {
  for (const [file, endpoint] of [["a.jpg", "photos"], ["a.webp", "feed"]]) {
    const { calls, service, uploadDir } = setup({ member: { photo_file: file } });
    fs.writeFileSync(path.join(uploadDir, file), "x");
    await service.runDue();
    assert.ok(calls[0].url.endsWith(`/123/${endpoint}`));
  }
});

test("uses the configured API version", async () => {
  for (const [api_version, expected] of [[null, "v27.0"], ["v28.0", "v28.0"]]) {
    const { calls, service } = setup({ settings: { api_version } });
    await service.runDue();
    assert.equal(calls[0].url, `https://graph.facebook.com/${expected}/123/feed`);
  }
});

test("refused posts are retried up to three times", async () => {
  const { calls, service, post } = setup({ reply: () => Response.json({ error: { message: "no", code: 190 } }, { status: 400 }) });
  for (let i = 0; i < 5; i += 1) await service.runDue();
  assert.equal(calls.length, 3);
  assert.equal(post().status, "failed");
});

test("posts without confirmation are only repeated manually", async () => {
  const { calls, service, post } = setup({ reply: () => { throw new Error("timeout"); } });
  await service.runDue();
  await service.runDue();
  assert.equal(calls.length, 1);
  assert.equal(post().status, "uncertain");
  await service.publishMember(7);
  assert.equal(calls.length, 2);
});

test("connection test rejects a token that is not from the page", async () => {
  const { service } = setup({ reply: () => Response.json({ id: "999", name: "Pessoa" }) });
  await assert.rejects(service.testConnection(), /não à página/);
});
