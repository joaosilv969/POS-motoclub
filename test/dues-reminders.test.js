const test = require("node:test");
const assert = require("node:assert/strict");

const { amountDue, createDuesReminderService } = require("../src/services/dues-reminders");

function setup({ configured = true, failFor = null } = {}) {
  const sent = [];
  const statuses = {};
  const members = [
    { id: 1, member_number: "1", name: "Ana", email: "ana@x.pt", paid_total: 10 },
    { id: 2, member_number: "2", name: "Rui", email: "rui@x.pt", paid_total: 30 },
    { id: 3, member_number: "3", name: "Zé", email: "invalido", paid_total: 0 },
    { id: 4, member_number: "4", name: "Eva", email: "eva@x.pt", paid_total: 0 },
  ];
  const service = createDuesReminderService({
    appName: () => "Clube",
    duesAmountForYear: async () => 30,
    pool: {
      execute: async (sql, params) => {
        if (sql.startsWith("SELECT")) return [members];
        statuses[params[0]] = params[2];
        return [{}];
      },
    },
    emailService: {
      getSettings: async () => ({ dues_subject: "Cota {{ano}}", dues_body: "{{nome}}: {{valor_falta}}" }),
      isConfigured: () => configured,
      openMailer: () => ({
        send: async (to, message) => {
          if (to === failFor) throw new Error("recusado");
          sent.push({ to, ...message });
        },
        close() {},
      }),
    },
  });
  return { sent, service, statuses };
}

test("amountDue rounds to cents and never goes negative", () => {
  assert.equal(amountDue(0.3, 0.1), 0.2);
  assert.equal(amountDue(10, 20), 0);
});

test("reminds only members with a valid email who still owe", async () => {
  const { sent, service, statuses } = setup();
  const result = await service.start(2026);
  assert.equal(result.count, 2);
  await result.done;
  assert.deepEqual(sent.map((mail) => mail.to), ["ana@x.pt", "eva@x.pt"]);
  assert.equal(sent[0].subject, "Cota 2026");
  assert.match(sent[0].text, /^Ana: 20,00/);
  assert.deepEqual(statuses, { 1: "sent", 4: "sent" });
});

test("one failure does not stop the others", async () => {
  const { service, statuses } = setup({ failFor: "ana@x.pt" });
  await (await service.start(2026)).done;
  assert.deepEqual(statuses, { 1: "failed", 4: "sent" });
});

test("refuses to start without email configured or while already sending", async () => {
  assert.equal((await setup({ configured: false }).service.start(2026)).reason, "not-configured");
  const { service } = setup();
  const [first, second] = await Promise.all([service.start(2026), service.start(2026)]);
  assert.equal(first.started, true);
  assert.equal(second.reason, "running");
});
