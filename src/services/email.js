const fs = require("fs");
const path = require("path");
const nodemailer = require("nodemailer");

const PLACEHOLDERS = [
  { key: "nome", description: "Nome do sócio" },
  { key: "numero", description: "Número de sócio" },
  { key: "email", description: "Email do sócio" },
  { key: "clube", description: "Nome da aplicação / clube" },
  { key: "data", description: "Data de hoje" },
];

const DEFAULT_DUES_SUBJECT = "Cota de {{ano}} por regularizar";
const DEFAULT_DUES_BODY =
  "Olá {{nome}},\n\nSegundo os nossos registos, a tua cota de {{ano}} ainda tem {{valor_falta}} por pagar.\n\nPodes regularizá-la na sede. Se já pagaste, ignora este email ou avisa-nos.\n\nSaudações,\n{{clube}}";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(value) {
  return EMAIL_PATTERN.test(String(value || "").trim());
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderTemplate(template, variables) {
  return String(template || "").replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(variables, key) ? String(variables[key] ?? "") : match,
  );
}

function textToHtml(text) {
  const paragraphs = String(text)
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((block) => `<p style="margin:0 0 1em">${escapeHtml(block).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
  return `<!DOCTYPE html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2421">${paragraphs}</body></html>`;
}

function createEmailService({ pool, attachmentsDir, appName }) {
  async function getSettings() {
    const [[row]] = await pool.execute("SELECT * FROM email_settings WHERE id = 1");
    const settings = row || {};
    // Environment variables act as defaults when nothing is configured in the UI.
    return {
      smtp_host: settings.smtp_host || process.env.SMTP_HOST || "",
      smtp_port: settings.smtp_port || Number(process.env.SMTP_PORT || 587),
      smtp_secure: settings.smtp_host ? Boolean(settings.smtp_secure) : process.env.SMTP_SECURE === "true",
      smtp_user: settings.smtp_user || process.env.SMTP_USER || "",
      smtp_password: settings.smtp_password || process.env.SMTP_PASSWORD || "",
      from_name: settings.from_name || "",
      from_email: settings.from_email || process.env.SMTP_FROM || "",
      reply_to: settings.reply_to || "",
      welcome_enabled: settings.welcome_enabled === undefined ? true : Boolean(settings.welcome_enabled),
      welcome_subject: settings.welcome_subject || "Bem-vindo ao {{clube}}, {{nome}}!",
      welcome_body: settings.welcome_body || "",
      dues_subject: settings.dues_subject || DEFAULT_DUES_SUBJECT,
      dues_body: settings.dues_body || DEFAULT_DUES_BODY,
    };
  }

  async function saveSettings(patch) {
    const columns = Object.keys(patch);
    if (columns.length === 0) {
      return;
    }
    const assignments = columns.map((column) => `${column} = VALUES(${column})`).join(", ");
    await pool.execute(
      `INSERT INTO email_settings (id, ${columns.join(", ")})
       VALUES (1, ${columns.map(() => "?").join(", ")})
       ON DUPLICATE KEY UPDATE ${assignments}`,
      columns.map((column) => patch[column]),
    );
  }

  async function listAttachments() {
    const [rows] = await pool.execute("SELECT * FROM email_attachments ORDER BY created_at ASC, id ASC");
    return rows;
  }

  function isConfigured(settings) {
    return Boolean(settings.smtp_host && settings.from_email);
  }

  function createTransport(settings, options = {}) {
    return nodemailer.createTransport({
      ...options,
      host: settings.smtp_host,
      port: Number(settings.smtp_port) || 587,
      secure: Boolean(settings.smtp_secure),
      auth: settings.smtp_user ? { user: settings.smtp_user, pass: settings.smtp_password } : undefined,
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000,
    });
  }

  // One connection reused for several emails. Call close() at the end.
  function openMailer(settings) {
    const transport = createTransport(settings, { pool: true, maxConnections: 1 });
    return {
      send: (to, message) =>
        transport.sendMail({
          from: settings.from_name ? { name: settings.from_name, address: settings.from_email } : settings.from_email,
          replyTo: settings.reply_to || undefined,
          to,
          ...message,
        }),
      close: () => transport.close(),
    };
  }

  function memberVariables(member) {
    return {
      nome: member.name || "",
      numero: member.member_number || "",
      email: member.email || "",
      clube: appName(),
      data: new Intl.DateTimeFormat("pt-PT").format(new Date()),
    };
  }

  async function buildWelcomeMessage(member, settings) {
    const variables = memberVariables(member);
    const subject = renderTemplate(settings.welcome_subject, variables);
    const text = renderTemplate(settings.welcome_body, variables);
    const attachments = (await listAttachments())
      .map((attachment) => ({
        filename: attachment.original_name,
        path: path.join(attachmentsDir, path.basename(attachment.file_name)),
        contentType: attachment.mime_type,
      }))
      .filter((attachment) => fs.existsSync(attachment.path));

    return { subject, text, html: textToHtml(text), attachments };
  }

  async function sendWelcome(member, { force = false } = {}) {
    const settings = await getSettings();

    if (!force && !settings.welcome_enabled) {
      return { sent: false, reason: "disabled" };
    }
    if (!isValidEmail(member.email)) {
      return { sent: false, reason: "no-email" };
    }
    if (!isConfigured(settings)) {
      return { sent: false, reason: "not-configured" };
    }

    const message = await buildWelcomeMessage(member, settings);
    const transport = createTransport(settings);
    await transport.sendMail({
      from: settings.from_name ? { name: settings.from_name, address: settings.from_email } : settings.from_email,
      replyTo: settings.reply_to || undefined,
      to: member.email,
      ...message,
    });

    await pool.execute("UPDATE members SET welcome_email_sent_at = NOW() WHERE id = ?", [member.id]);
    return { sent: true };
  }

  async function sendTest(to) {
    const settings = await getSettings();
    if (!isConfigured(settings)) {
      throw new Error("Configure o servidor SMTP e o remetente antes de enviar.");
    }
    const sample = { id: 0, name: "Sócio Exemplo", member_number: "000", email: to };
    const message = await buildWelcomeMessage(sample, settings);
    const transport = createTransport(settings);
    await transport.sendMail({
      from: settings.from_name ? { name: settings.from_name, address: settings.from_email } : settings.from_email,
      replyTo: settings.reply_to || undefined,
      to,
      ...message,
      subject: `[TESTE] ${message.subject}`,
    });
  }

  function preview(settings) {
    const variables = memberVariables({ name: "Sócio Exemplo", member_number: "000", email: "socio@exemplo.pt" });
    return {
      subject: renderTemplate(settings.welcome_subject, variables),
      body: renderTemplate(settings.welcome_body, variables),
    };
  }

  return {
    getSettings,
    isConfigured,
    listAttachments,
    openMailer,
    preview,
    saveSettings,
    sendTest,
    sendWelcome,
  };
}

module.exports = {
  PLACEHOLDERS,
  createEmailService,
  escapeHtml,
  isValidEmail,
  renderTemplate,
  textToHtml,
};
