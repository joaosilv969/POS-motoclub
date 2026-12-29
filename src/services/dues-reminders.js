const { isValidEmail, renderTemplate, textToHtml } = require("./email");

const REMINDER_INTERVAL_DAYS = 7;

const PLACEHOLDERS = [
  { key: "nome", description: "Nome do sócio" },
  { key: "numero", description: "Número de sócio" },
  { key: "ano", description: "Ano da cota" },
  { key: "valor_cota", description: "Valor da cota" },
  { key: "valor_falta", description: "Valor em falta" },
  { key: "clube", description: "Nome da aplicação / clube" },
];

const euros = new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" });

function amountDue(expected, paid) {
  return Math.max(0, Math.round((Number(expected || 0) - Number(paid || 0)) * 100) / 100);
}

function createDuesReminderService({ pool, emailService, appName, duesAmountForYear }) {
  let running = false;

  function buildMessage(settings, member, year, expected) {
    const variables = {
      nome: member.name,
      numero: member.member_number,
      ano: year,
      valor_cota: euros.format(expected),
      valor_falta: euros.format(amountDue(expected, member.paid_total)),
      clube: appName(),
    };
    const text = renderTemplate(settings.dues_body, variables);
    return { subject: renderTemplate(settings.dues_subject, variables), text, html: textToHtml(text) };
  }

  // Active members with an email who still owe this year and were not reminded in the last days.
  async function pending(year) {
    const expected = await duesAmountForYear(year);
    const [members] = await pool.execute(
      `SELECT m.id, m.member_number, m.name, m.email,
         (SELECT COALESCE(SUM(p.amount), 0) FROM member_dues_payments p
          WHERE p.member_id = m.id AND p.year = ? AND p.status = 'paid') AS paid_total
       FROM members m
       LEFT JOIN dues_reminders r ON r.member_id = m.id AND r.year = ?
       WHERE m.active = 1 AND m.email IS NOT NULL
         AND (r.member_id IS NULL OR r.status = 'failed'
           OR (r.status = 'sent' AND r.updated_at < NOW() - INTERVAL ${REMINDER_INTERVAL_DAYS} DAY)
           OR (r.status = 'sending' AND r.updated_at < NOW() - INTERVAL 1 HOUR))
       ORDER BY m.name`,
      [year, year],
    );
    return {
      expected,
      members: members.filter((member) => isValidEmail(member.email) && amountDue(expected, member.paid_total) > 0),
    };
  }

  function setStatus(memberId, year, status, errorMessage = null) {
    return pool.execute(
      `INSERT INTO dues_reminders (member_id, year, status, error_message, updated_at) VALUES (?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE status = VALUES(status), error_message = VALUES(error_message), updated_at = NOW()`,
      [memberId, year, status, errorMessage],
    );
  }

  async function sendAll(settings, year, { expected, members }) {
    const mailer = emailService.openMailer(settings);
    try {
      for (const member of members) {
        await setStatus(member.id, year, "sending");
        try {
          await mailer.send(member.email, buildMessage(settings, member, year, expected));
        } catch (error) {
          console.error(`Erro ao enviar aviso de cotas (sócio ${member.id}):`, error.message);
          await setStatus(member.id, year, "failed", String(error.message).slice(0, 500));
          continue;
        }
        await setStatus(member.id, year, "sent");
      }
    } finally {
      mailer.close();
    }
  }

  // Sends in the background, because SMTP can take seconds per member.
  async function start(year) {
    if (running) {
      return { started: false, reason: "running" };
    }
    running = true;
    let done = Promise.resolve();
    try {
      const settings = await emailService.getSettings();
      if (!emailService.isConfigured(settings)) {
        return { started: false, reason: "not-configured" };
      }
      const batch = await pending(year);
      if (batch.members.length === 0) {
        return { started: false, reason: "none" };
      }
      done = sendAll(settings, year, batch).catch((error) => console.error("Erro ao enviar avisos de cotas:", error));
      return { started: true, count: batch.members.length, done };
    } finally {
      done.finally(() => {
        running = false;
      });
    }
  }

  function preview(settings) {
    return buildMessage(settings, { name: "Sócio Exemplo", member_number: "000", paid_total: 10 }, new Date().getFullYear(), 30);
  }

  return { pending, preview, start };
}

module.exports = { PLACEHOLDERS, REMINDER_INTERVAL_DAYS, amountDue, createDuesReminderService };
