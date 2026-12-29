require("dotenv").config();

const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const express = require("express");
const expressLayouts = require("express-ejs-layouts");
const session = require("express-session");
const createMySQLSessionStore = require("express-mysql-session");
const helmet = require("helmet");
const pool = require("./db");
const { createBrandConfigStore } = require("./config/brand-config");
const asyncRoute = require("./lib/async-route");
const flash = require("./lib/flash");
const { createLiveUpdates, isLiveCheck, stampPage } = require("./lib/live-updates");
const { createLoginLimiter } = require("./lib/login-limiter");
const { issueLoginCaptcha, verifyLoginCaptcha } = require("./lib/login-captcha");
const { currentYear, parseInteger, parseNumber } = require("./lib/parsing");
const { requireAdmin, requireAuth } = require("./middleware/auth");
const { createPaymentMethodService } = require("./services/payment-methods");
const { createTranslator, getSupportedLanguages, normalizeLanguage, translateHtml } = require("./i18n");
const {
  makePercent,
  normalizeDuesReportFilters,
  normalizeMerchReportFilters,
  normalizeReportFilters,
  normalizeStockReportFilters,
  preserveDuesReportQuery,
  preserveMerchReportQuery,
  preserveReportQuery,
  preserveStockReportQuery,
  rowsToCsv,
} = require("./services/report-utils");
const { PLACEHOLDERS: WHATSAPP_PLACEHOLDERS, createWhatsappService } = require("./services/whatsapp");
const { createRidesRouter } = require("./routes/rides");
const { createProductImageUpload } = require("./uploads/product-images");
const { CLUB_DOCUMENTS, createMemberFileUploads } = require("./uploads/member-files");
const { PLACEHOLDERS: EMAIL_PLACEHOLDERS, createEmailService, isValidEmail } = require("./services/email");
const { createDefaultPasswordCheck } = require("./services/default-passwords");
const { PLACEHOLDERS: DUES_PLACEHOLDERS, REMINDER_INTERVAL_DAYS, createDuesReminderService } = require("./services/dues-reminders");
const { DEFAULT_API_VERSION, PLACEHOLDERS: FACEBOOK_PLACEHOLDERS, createFacebookService } = require("./services/facebook");

const app = express();
// The application is only reachable through the reverse proxy, which says whether the visit was over HTTPS.
app.set("trust proxy", 1);
const uploadDir = process.env.UPLOAD_DIR || path.join(__dirname, "..", "uploads");
const port = Number(process.env.APP_PORT || 3000);
const assetVersion = process.env.ASSET_VERSION || String(Date.now());

fs.mkdirSync(uploadDir, { recursive: true });

const brandConfig = createBrandConfigStore(uploadDir);
const paymentMethods = createPaymentMethodService({ pool });
const loginLimiter = createLoginLimiter();
const liveUpdates = createLiveUpdates();
const defaultPasswords = createDefaultPasswordCheck({ pool });

function createMoneyFormatter(locale = "pt-PT") {
  return (value) =>
    new Intl.NumberFormat(locale, {
      style: "currency",
      currency: "EUR",
    }).format(Number(value || 0));
}

function createDateTimeFormatter(locale = "pt-PT") {
  return (value) => {
    if (!value) {
      return "";
    }

    return new Intl.DateTimeFormat(locale, {
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(value));
  };
}

function generateReceiptNumber(prefix) {
  const safePrefix = String(prefix || "").trim().toUpperCase();
  const normalizedPrefix = /^[A-Z]{1,3}$/.test(safePrefix) ? safePrefix : "V";
  return `${normalizedPrefix}${Date.now()}${Math.floor(Math.random() * 1000)}`;
}

function duesDefaultAmount() {
  return brandConfig.duesDefaultAmount();
}

async function duesAmountForYear(year) {
  const normalizedYear = parseInteger(year, currentYear());
  const [[row]] = await pool.execute("SELECT amount FROM dues_years WHERE year = ? LIMIT 1", [normalizedYear]);
  if (row && Number(row.amount) > 0) {
    return Number(row.amount);
  }
  return duesDefaultAmount();
}

const MySQLStore = createMySQLSessionStore(session);
const sessionStore = new MySQLStore({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "bar_user",
  password: process.env.DB_PASSWORD || "bar_password",
  database: process.env.DB_NAME || "bar_db",
  clearExpired: true,
  checkExpirationInterval: 1000 * 60 * 15,
  expiration: 1000 * 60 * 60 * 10,
});

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(expressLayouts);
app.set("layout", "layout");

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "blob:"],
        connectSrc: ["'self'"],
        "upgrade-insecure-requests": null,
      },
    },
    hsts: false,
  }),
);
app.use(express.urlencoded({ extended: false }));
app.use(express.json());
app.use(
  session({
    secret: process.env.SESSION_SECRET || "dev-secret-change-me",
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      // Secure over HTTPS, while still allowing access by IP over HTTP.
      secure: "auto",
      maxAge: 1000 * 60 * 60 * 10,
    },
  }),
);

app.use((req, res, next) => {
  const locale = normalizeLanguage(req.session.language || "pt-PT");
  req.session.language = locale;
  req.language = locale;
  req.t = createTranslator(locale);

  const originalRender = res.render.bind(res);
  res.render = (view, options, callback) => {
    let renderOptions = options;
    let renderCallback = callback;

    if (typeof renderOptions === "function") {
      renderCallback = renderOptions;
      renderOptions = undefined;
    }

    return originalRender(view, renderOptions, (error, html) => {
      if (error) {
        if (typeof renderCallback === "function") {
          return renderCallback(error);
        }
        return next(error);
      }

      const localizedHtml = stampPage(translateHtml(html, locale));
      if (typeof renderCallback === "function") {
        return renderCallback(null, localizedHtml);
      }
      return res.send(localizedHtml);
    });
  };

  next();
});

app.use(
  "/assets",
  express.static(path.join(__dirname, "..", "public"), {
    etag: true,
    immutable: process.env.NODE_ENV === "production",
    maxAge: process.env.NODE_ENV === "production" ? "30d" : 0,
  }),
);

app.use(liveUpdates.middleware);
app.get("/live/events", liveUpdates.stream);

async function verifyAdminCancelPin(connection, pin) {
  const normalizedPin = String(pin || "").trim();
  if (!normalizedPin) {
    return null;
  }

  const [admins] = await connection.execute(
    "SELECT id, password_hash, cancel_pin_hash FROM users WHERE active = 1 AND role = 'admin' ORDER BY id",
  );

  for (const admin of admins) {
    if (!admin) {
      continue;
    }

    if (admin.cancel_pin_hash) {
      if (await bcrypt.compare(normalizedPin, admin.cancel_pin_hash)) {
        return admin.id;
      }
      continue;
    }

    // Backwards compatibility: if PIN not set yet, accept the admin password as PIN.
    if (admin.password_hash && (await bcrypt.compare(normalizedPin, admin.password_hash))) {
      return admin.id;
    }
  }

  return null;
}

async function findUserByLoginPin(connection, pin) {
  const normalizedPin = String(pin || "").trim();
  if (!/^\d{4,10}$/.test(normalizedPin)) {
    return null;
  }

  const [users] = await connection.execute(
    "SELECT id, name, email, role, active, login_pin_hash FROM users WHERE active = 1 AND login_pin_hash IS NOT NULL ORDER BY id",
  );

  for (const user of users) {
    if (user.login_pin_hash && (await bcrypt.compare(normalizedPin, user.login_pin_hash))) {
      return user;
    }
  }

  return null;
}

async function loginPinExists(connection, pin, excludedUserId = null) {
  const normalizedPin = String(pin || "").trim();
  if (!/^\d{4,10}$/.test(normalizedPin)) {
    return false;
  }

  const [users] = excludedUserId
    ? await connection.execute(
        "SELECT id, login_pin_hash FROM users WHERE login_pin_hash IS NOT NULL AND id <> ? ORDER BY id",
        [excludedUserId],
      )
    : await connection.execute("SELECT id, login_pin_hash FROM users WHERE login_pin_hash IS NOT NULL ORDER BY id");

  for (const user of users) {
    if (user.login_pin_hash && (await bcrypt.compare(normalizedPin, user.login_pin_hash))) {
      return true;
    }
  }

  return false;
}

app.use((req, res, next) => {
  const currentBrandMarkImage = brandConfig.get().brandMarkImage || null;
  res.locals.currentUser = req.session.user || null;
  // A background check must not use up a message the user has not seen yet.
  const liveCheck = isLiveCheck(req);
  res.locals.flash = liveCheck ? null : req.session.flash || null;
  res.locals.currentPath = req.path;
  res.locals.currentUrl = req.originalUrl;
  res.locals.language = req.language;
  res.locals.locale = req.language;
  res.locals.t = req.t;
  res.locals.availableLanguages = getSupportedLanguages();
  res.locals.brandMarkImage = currentBrandMarkImage;
  res.locals.brandMarkUrl = currentBrandMarkImage ? `/brand-mark?v=${encodeURIComponent(currentBrandMarkImage)}` : null;
  res.locals.appName = brandConfig.appName();
  res.locals.appSubtitle = brandConfig.appSubtitle();
  res.locals.duesDefaultAmount = duesDefaultAmount();
  res.locals.defaultLowStockThreshold = brandConfig.defaultLowStockThreshold();
  res.locals.receiptPrefixBar = brandConfig.receiptPrefixBar();
  res.locals.receiptPrefixMerchandising = brandConfig.receiptPrefixMerchandising();
  res.locals.assetVersion = assetVersion;
  res.locals.defaultPasswordUsers = defaultPasswords.list();
  res.locals.money = createMoneyFormatter(req.language);
  res.locals.formatDateTime = createDateTimeFormatter(req.language);
  res.locals.makePercent = makePercent;
  if (!liveCheck) {
    delete req.session.flash;
  }
  next();
});

// Email attachments live inside the uploads volume but are only visible to admins.
app.use("/uploads/email-attachments", requireAdmin);
app.use("/uploads", requireAuth, express.static(uploadDir));

const { deleteUpload, removeProductImages, saveProductImage, uploadProductImage } = createProductImageUpload({
  flash,
  pool,
  uploadDir,
});

const emailAttachmentsDir = path.join(uploadDir, "email-attachments");
const {
  MAX_MEMBER_IMAGES,
  discardUploadedFiles,
  saveMemberPhoto,
  uploadedFiles,
  removeEmailAttachment,
  removeMemberImages,
  saveClubDocument,
  saveEmailAttachments,
  saveMemberImages,
  uploadClubDocument,
  uploadEmailAttachments,
  uploadMemberImages,
} = createMemberFileUploads({
  attachmentsDir: emailAttachmentsDir,
  flash,
  pool,
  uploadDir,
});

const emailService = createEmailService({
  appName: () => brandConfig.appName(),
  attachmentsDir: emailAttachmentsDir,
  pool,
});

const duesReminders = createDuesReminderService({
  appName: () => brandConfig.appName(),
  duesAmountForYear,
  emailService,
  pool,
});

const whatsappService = createWhatsappService({ appName: () => brandConfig.appName(), pool });

const facebookService = createFacebookService({
  appName: () => brandConfig.appName(),
  pool,
  uploadDir,
});

function welcomeEmailFlashSuffix(result) {
  if (!result) {
    return "";
  }
  if (result.sent) {
    return " Email de boas-vindas enviado.";
  }
  if (result.reason === "not-configured") {
    return " O email de boas-vindas não foi enviado: o servidor de email não está configurado.";
  }
  if (result.reason === "error") {
    return ` Não foi possível enviar o email de boas-vindas (${result.message}).`;
  }
  return "";
}

async function trySendWelcome(member, options) {
  try {
    return await emailService.sendWelcome(member, options);
  } catch (error) {
    console.error("Erro ao enviar email de boas-vindas:", error);
    return { sent: false, reason: "error", message: error.message };
  }
}

async function getActiveCategories(scope = "bar") {
  const normalizedScope = scope === "merchandising" ? "merchandising" : "bar";
  try {
    const [categories] = await pool.execute("SELECT * FROM categories WHERE active = 1 AND scope = ? ORDER BY name", [normalizedScope]);
    return categories;
  } catch (error) {
    // Backwards compatibility: older DBs might not have `categories.scope` yet.
    if (error && (error.code === "ER_BAD_FIELD_ERROR" || error.code === "ER_PARSE_ERROR")) {
      const [categories] = await pool.execute("SELECT * FROM categories WHERE active = 1 ORDER BY name");
      return categories;
    }
    throw error;
  }
}

function productTypeLabel(type) {
  if (type === "merchandising") {
    return "Merchandising";
  }

  if (type === "bar") {
    return "Bar";
  }

  return "Produtos";
}

async function renderProductIndex(req, res, productType = null) {
  const employeeFilter = req.session.user.role === "employee" ? "AND p.active = 1" : "";
  const typeFilter = productType ? "AND p.product_type = ?" : "";
  const params = [];

  if (productType) {
    params.push(productType);
  }

  const [products] = await pool.execute(
    `SELECT p.*, c.name AS category_name, pi.file_name AS image_file
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       LEFT JOIN product_images pi ON pi.product_id = p.id AND pi.is_primary = 1
       WHERE p.deleted_at IS NULL ${employeeFilter} ${typeFilter}
       ORDER BY c.name ASC, p.name ASC`,
    params,
  );

  const sectionPaths = {
    bar: {
      newProductPath: "/bar-products/new",
      returnPath: "/bar-products",
      salePath: null,
    },
    merchandising: {
      newProductPath: "/merchandising/new",
      returnPath: "/merchandising",
      salePath: null,
    },
    default: {
      newProductPath: "/bar-products/new",
      returnPath: "/products",
      salePath: null,
    },
  };

  const paths = sectionPaths[productType] || sectionPaths.default;

  res.render("products/index", {
    title: productTypeLabel(productType),
    products,
    newProductPath: paths.newProductPath,
    returnPath: paths.returnPath,
    salePath: paths.salePath,
  });
}

async function renderProductForm(req, res, { title, product = null, image = null, action, productType = null, returnPath = "/products" }) {
  return res.render("products/form", {
    title,
    product,
    image,
    categories: await getActiveCategories(productType || (product ? product.product_type : "bar")),
    action,
    productType,
    returnPath,
  });
}

function buildProductFromRequest(req, fixedProductType = null) {
  return {
    categoryId: parseInteger(req.body.category_id),
    name: String(req.body.name || "").trim(),
    productType: fixedProductType || (Array.isArray(req.body.product_type) ? req.body.product_type[0] : req.body.product_type),
    size: String(req.body.size || "").trim() || null,
    shortDescription: String(req.body.short_description || "").trim(),
    referenceCode: String(req.body.reference_code || "").trim().toUpperCase(),
    price: parseNumber(req.body.price),
    stock: parseInteger(req.body.stock),
    lowStockThreshold: parseInteger(req.body.low_stock_threshold, brandConfig.defaultLowStockThreshold()),
    active: req.body.active ? 1 : 0,
    availableForSale: req.body.available_for_sale ? 1 : 0,
  };
}

function dateFilters(query, alias = "s") {
  const filters = [];
  const params = [];

  if (query.start_date) {
    filters.push(`${alias}.created_at >= ?`);
    params.push(query.start_date);
  }

  if (query.end_date) {
    filters.push(`${alias}.created_at < DATE_ADD(?, INTERVAL 1 DAY)`);
    params.push(query.end_date);
  }

  return {
    where: filters.length > 0 ? `AND ${filters.join(" AND ")}` : "",
    params,
  };
}

function reportItemFilters(filters) {
  const clauses = ["s.status = 'completed'"];
  const params = [];

  if (filters.startDate) {
    clauses.push("s.created_at >= ?");
    params.push(filters.startDate);
  }

  if (filters.endDate) {
    clauses.push("s.created_at < DATE_ADD(?, INTERVAL 1 DAY)");
    params.push(filters.endDate);
  }

  if (filters.paymentMethodId) {
    clauses.push("s.payment_method_id = ?");
    params.push(filters.paymentMethodId);
  }

  if (filters.userId) {
    clauses.push("s.user_id = ?");
    params.push(filters.userId);
  }

  if (filters.area !== "all") {
    clauses.push("p.product_type = ?");
    params.push(filters.area);
  }

  if (filters.categoryId) {
    clauses.push("p.category_id = ?");
    params.push(filters.categoryId);
  }

  return {
    where: `WHERE ${clauses.join(" AND ")}`,
    params,
  };
}

function decorateReportRows(rows, valueKey = "total") {
  const max = Math.max(0, ...rows.map((row) => Number(row[valueKey] || 0)));
  return rows.map((row) => ({
    ...row,
    percent: makePercent(row[valueKey], max),
  }));
}

function reportExportLink(type, queryString) {
  return `/reports/export/${type}${queryString ? `?${queryString}` : ""}`;
}

function duesPaymentFilters(filters, alias = "mdp") {
  const clauses = [`${alias}.year = ?`, `${alias}.status = 'paid'`];
  const params = [filters.year];

  if (filters.startDate) {
    clauses.push(`${alias}.paid_at >= ?`);
    params.push(filters.startDate);
  }

  if (filters.endDate) {
    clauses.push(`${alias}.paid_at < DATE_ADD(?, INTERVAL 1 DAY)`);
    params.push(filters.endDate);
  }

  if (filters.paymentMethodId) {
    clauses.push(`${alias}.payment_method_id = ?`);
    params.push(filters.paymentMethodId);
  }

  return {
    where: clauses.join(" AND "),
    params,
  };
}

function memberSearchFilter(filters, alias = "m") {
  if (!filters.search) {
    return { where: "", params: [] };
  }

  return {
    where: `AND (${alias}.member_number LIKE ? OR ${alias}.name LIKE ?)`,
    params: [`%${filters.search}%`, `%${filters.search}%`],
  };
}

function duesExportLink(type, queryString) {
  return `/reports/dues/export/${type}${queryString ? `?${queryString}` : ""}`;
}

function stockProductFilters(filters) {
  const clauses = ["p.deleted_at IS NULL"];
  const params = [];

  if (filters.area !== "all") {
    clauses.push("p.product_type = ?");
    params.push(filters.area);
  }

  if (filters.categoryId) {
    clauses.push("p.category_id = ?");
    params.push(filters.categoryId);
  }

  if (filters.status === "low") {
    clauses.push("p.stock > 0 AND p.stock <= p.low_stock_threshold");
  } else if (filters.status === "out") {
    clauses.push("p.stock <= 0");
  } else if (filters.status === "ok") {
    clauses.push("p.stock > p.low_stock_threshold");
  }

  if (filters.search) {
    clauses.push("(p.name LIKE ? OR p.reference_code LIKE ?)");
    params.push(`%${filters.search}%`, `%${filters.search}%`);
  }

  return {
    where: `WHERE ${clauses.join(" AND ")}`,
    params,
  };
}

function stockMovementFilters(filters) {
  const clauses = [];
  const params = [];

  if (filters.area !== "all") {
    clauses.push("p.product_type = ?");
    params.push(filters.area);
  }

  if (filters.categoryId) {
    clauses.push("p.category_id = ?");
    params.push(filters.categoryId);
  }

  if (filters.movementType !== "all") {
    clauses.push("sm.type = ?");
    params.push(filters.movementType);
  }

  if (filters.startDate) {
    clauses.push("sm.created_at >= ?");
    params.push(filters.startDate);
  }

  if (filters.endDate) {
    clauses.push("sm.created_at < DATE_ADD(?, INTERVAL 1 DAY)");
    params.push(filters.endDate);
  }

  if (filters.search) {
    clauses.push("(p.name LIKE ? OR p.reference_code LIKE ?)");
    params.push(`%${filters.search}%`, `%${filters.search}%`);
  }

  return {
    where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "",
    params,
  };
}

function stockExportLink(type, queryString) {
  return `/stock/export/${type}${queryString ? `?${queryString}` : ""}`;
}

function merchReportFilters(filters) {
  const clauses = ["s.status = 'completed'", "p.product_type = 'merchandising'"];
  const params = [];

  if (filters.startDate) {
    clauses.push("s.created_at >= ?");
    params.push(filters.startDate);
  }

  if (filters.endDate) {
    clauses.push("s.created_at < DATE_ADD(?, INTERVAL 1 DAY)");
    params.push(filters.endDate);
  }

  if (filters.categoryId) {
    clauses.push("p.category_id = ?");
    params.push(filters.categoryId);
  }

  if (filters.paymentMethodId) {
    clauses.push("s.payment_method_id = ?");
    params.push(filters.paymentMethodId);
  }

  if (filters.userId) {
    clauses.push("s.user_id = ?");
    params.push(filters.userId);
  }

  if (filters.memberSearch) {
    clauses.push("(s.member_number LIKE ? OR s.member_name LIKE ?)");
    params.push(`%${filters.memberSearch}%`, `%${filters.memberSearch}%`);
  }

  if (filters.productSearch) {
    clauses.push("(p.name LIKE ? OR si.product_name LIKE ? OR p.reference_code LIKE ?)");
    params.push(`%${filters.productSearch}%`, `%${filters.productSearch}%`, `%${filters.productSearch}%`);
  }

  return {
    where: `WHERE ${clauses.join(" AND ")}`,
    params,
  };
}

function merchExportLink(type, queryString) {
  return `/reports/merchandising/export/${type}${queryString ? `?${queryString}` : ""}`;
}

app.get("/", requireAuth, (req, res) => {
  res.redirect(req.session.user.role === "admin" ? "/dashboard" : "/home");
});

app.get(
  "/home",
  requireAuth,
  (req, res) => {
    if (req.session.user.role === "admin") {
      return res.redirect("/dashboard");
    }

    return res.render("home", { title: "Início" });
  },
);

app.get("/login", (req, res) => {
  if (req.session.user) {
    return res.redirect("/");
  }

  const captchaToken = issueLoginCaptcha(req.session);
  return res.render("login", { title: "Entrar", layout: "auth-layout", captchaToken });
});

app.post(
  "/login",
  asyncRoute(async (req, res) => {
    if (loginLimiter.isBlocked(req.ip)) {
      flash(req, "error", "Demasiadas tentativas falhadas. Aguarde 15 minutos e tente novamente.");
      return res.redirect("/login");
    }

    if (!verifyLoginCaptcha(req.session, req.body)) {
      flash(req, "error", "Confirme que não é um robô.");
      return res.redirect("/login");
    }

    const identifier = String(req.body.identifier || "").trim();
    const password = String(req.body.password || "");
    const pin = String(req.body.pin || "").trim();

    loginLimiter.recordAttempt(req.ip);
    let user = null;

    if (identifier || password) {
      const normalized = identifier.toLowerCase();
      const [users] = await pool.execute(
        "SELECT * FROM users WHERE active = 1 AND (LOWER(email) = ? OR LOWER(name) = ?)",
        [normalized, normalized],
      );
      const candidate = users[0];

      if (candidate && (await bcrypt.compare(password, candidate.password_hash))) {
        user = candidate;
      }
    }

    if (!user && pin) {
      user = await findUserByLoginPin(pool, pin);
    }

    if (!user) {
      flash(req, "error", "Credenciais inválidas.");
      return res.redirect("/login");
    }
    loginLimiter.reset(req.ip);

    req.session.user = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    };

    return res.redirect("/");
  }),
);

app.post("/logout", requireAuth, (req, res) => {
  req.session.destroy(() => {
    res.redirect("/login");
  });
});

app.post("/language", (req, res) => {
  req.session.language = normalizeLanguage(req.body.language);
  const returnTo = String(req.body.return_to || "").trim();

  if (returnTo.startsWith("/")) {
    return res.redirect(returnTo);
  }

  return res.redirect(req.session.user ? "/" : "/login");
});

app.get("/brand-mark", (req, res) => {
  const { brandMarkImage } = brandConfig.get();
  if (!brandMarkImage) {
    return res.status(404).end();
  }

  return res.sendFile(path.join(uploadDir, brandMarkImage), {
    etag: true,
    immutable: true,
    maxAge: "30d",
  });
});

app.get(
  "/settings",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const [duesYears] = await pool.execute("SELECT * FROM dues_years ORDER BY year DESC");
    const [emailSettings, facebookSettings] = await Promise.all([emailService.getSettings(), facebookService.getSettings()]);
    res.render("settings", {
      title: "Configuração",
      integrations: [
        {
          name: "Email",
          description: "Servidor SMTP, boas-vindas, estatutos, regulamento interno e aviso de cotas",
          href: "/settings/email",
          configured: emailService.isConfigured(emailSettings),
        },
        {
          name: "Facebook",
          description: "Ligação à página, versão da API e texto dos aniversários",
          href: "/settings/facebook",
          configured: facebookService.isConfigured(facebookSettings),
        },
        { name: "WhatsApp", description: "Textos dos passeios e dos cancelamentos", href: "/settings/whatsapp", configured: true },
      ],
      brandMarkImage: brandConfig.get().brandMarkImage || null,
      appName: brandConfig.appName(),
      appSubtitle: brandConfig.appSubtitle(),
      defaultLowStockThreshold: brandConfig.defaultLowStockThreshold(),
      receiptPrefixBar: brandConfig.receiptPrefixBar(),
      receiptPrefixMerchandising: brandConfig.receiptPrefixMerchandising(),
      duesDefaultAmount: duesDefaultAmount(),
      duesYears,
    });
  }),
);

app.post(
  "/settings/app",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const name = String(req.body.app_name || "").trim();
    const subtitle = String(req.body.app_subtitle || "").trim();
    const threshold = parseInteger(req.body.default_low_stock_threshold, brandConfig.defaultLowStockThreshold());
    const barPrefix = String(req.body.receipt_prefix_bar || "").trim().toUpperCase();
    const merchPrefix = String(req.body.receipt_prefix_merchandising || "").trim().toUpperCase();

    if (name && name.length > 40) {
      flash(req, "error", "O nome da aplicação é demasiado longo (máx. 40 caracteres).");
      return res.redirect("/settings");
    }

    if (subtitle && subtitle.length > 60) {
      flash(req, "error", "O subtítulo é demasiado longo (máx. 60 caracteres).");
      return res.redirect("/settings");
    }

    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 9999) {
      flash(req, "error", "Indique um valor válido para o alerta de stock baixo.");
      return res.redirect("/settings");
    }

    if (barPrefix && !/^[A-Z]{1,3}$/.test(barPrefix)) {
      flash(req, "error", "O prefixo de recibo (Bar) deve ter 1 a 3 letras (A-Z).");
      return res.redirect("/settings");
    }

    if (merchPrefix && !/^[A-Z]{1,3}$/.test(merchPrefix)) {
      flash(req, "error", "O prefixo de recibo (Merchandising) deve ter 1 a 3 letras (A-Z).");
      return res.redirect("/settings");
    }

    const currentBrandConfig = brandConfig.get();
    brandConfig.update({
      appName: name || currentBrandConfig.appName,
      appSubtitle: subtitle || currentBrandConfig.appSubtitle,
      defaultLowStockThreshold: threshold,
      receiptPrefixBar: barPrefix || currentBrandConfig.receiptPrefixBar,
      receiptPrefixMerchandising: merchPrefix || currentBrandConfig.receiptPrefixMerchandising,
    });
    flash(req, "success", "Configuração atualizada.");
    return res.redirect("/settings");
  }),
);

app.post(
  "/settings/cancel-pin",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const pin = String(req.body.cancel_pin || "").trim();
    if (!/^\d{4,10}$/.test(pin)) {
      flash(req, "error", "O PIN deve ter entre 4 e 10 dígitos.");
      return res.redirect("/settings");
    }

    const hash = await bcrypt.hash(pin, 12);
    await pool.execute("UPDATE users SET cancel_pin_hash = ? WHERE id = ? AND role = 'admin'", [hash, req.session.user.id]);
    flash(req, "success", "PIN de cancelamento atualizado.");
    return res.redirect("/settings");
  }),
);

app.post(
  "/settings/branding",
  requireAdmin,
  uploadProductImage,
  asyncRoute(async (req, res) => {
    if (!req.file) {
      flash(req, "error", "Selecione uma imagem para atualizar o logótipo.");
      return res.redirect("/settings");
    }

    const currentBrandConfig = brandConfig.get();
    if (currentBrandConfig.brandMarkImage) {
      deleteUpload(currentBrandConfig.brandMarkImage);
    }

    brandConfig.update({ brandMarkImage: req.file.filename });
    flash(req, "success", "Logótipo atualizado com sucesso.");
    return res.redirect("/settings");
  }),
);

app.post(
  "/settings/dues",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const amount = parseNumber(req.body.dues_default_amount, 0);
    if (!Number.isFinite(amount) || amount < 0) {
      flash(req, "error", "Indique um valor válido.");
      return res.redirect("/settings");
    }

    brandConfig.update({ duesDefaultAmount: amount });
    flash(req, "success", "Valor default da cota atualizado.");
    return res.redirect("/settings");
  }),
);

app.post(
  "/settings/dues/year",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const year = parseInteger(req.body.year, currentYear());
    const amount = parseNumber(req.body.amount, 0);

    if (!year || year < 2000 || year > 2100 || !Number.isFinite(amount) || amount <= 0) {
      flash(req, "error", "Indique ano e valor válidos.");
      return res.redirect("/settings");
    }

    await pool.execute(
      `INSERT INTO dues_years (year, amount)
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE amount = VALUES(amount), updated_at = CURRENT_TIMESTAMP`,
      [year, amount],
    );

    flash(req, "success", "Valor da cota atualizado para o ano indicado.");
    return res.redirect("/settings");
  }),
);

app.get(
  "/settings/email",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const settings = await emailService.getSettings();
    const attachments = await emailService.listAttachments();
    res.render("settings-email", {
      title: "Configuração de email",
      settings,
      hasPassword: Boolean(settings.smtp_password),
      configured: emailService.isConfigured(settings),
      attachments: attachments.filter((attachment) => !attachment.kind),
      clubDocuments: CLUB_DOCUMENTS.map((document) => ({
        ...document,
        file: attachments.find((attachment) => attachment.kind === document.kind) || null,
      })),
      placeholders: EMAIL_PLACEHOLDERS,
      preview: emailService.preview(settings),
      duesPlaceholders: DUES_PLACEHOLDERS,
      duesPreview: duesReminders.preview(settings),
    });
  }),
);

app.post(
  "/settings/email/smtp",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const host = String(req.body.smtp_host || "").trim();
    const port = parseInteger(req.body.smtp_port, 587);
    const user = String(req.body.smtp_user || "").trim();
    const password = String(req.body.smtp_password || "");
    const fromName = String(req.body.from_name || "").trim();
    const fromEmail = String(req.body.from_email || "").trim();
    const replyTo = String(req.body.reply_to || "").trim();

    if (!port || port < 1 || port > 65535) {
      flash(req, "error", "Indique uma porta SMTP válida.");
      return res.redirect("/settings/email");
    }

    if (fromEmail && !isValidEmail(fromEmail)) {
      flash(req, "error", "O email do remetente não é válido.");
      return res.redirect("/settings/email");
    }

    if (replyTo && !isValidEmail(replyTo)) {
      flash(req, "error", "O email de resposta não é válido.");
      return res.redirect("/settings/email");
    }

    const patch = {
      smtp_host: host || null,
      smtp_port: port,
      smtp_secure: req.body.smtp_secure ? 1 : 0,
      smtp_user: user || null,
      from_name: fromName.slice(0, 120) || null,
      from_email: fromEmail || null,
      reply_to: replyTo || null,
    };

    // Keep the stored password unless a new one is typed or removal is requested.
    if (req.body.clear_password) {
      patch.smtp_password = null;
    } else if (password) {
      patch.smtp_password = password;
    }

    await emailService.saveSettings(patch);
    flash(req, "success", "Servidor de email atualizado.");
    return res.redirect("/settings/email");
  }),
);

app.post(
  "/settings/email/welcome",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const subject = String(req.body.welcome_subject || "").trim();
    const body = String(req.body.welcome_body || "").replace(/\r\n/g, "\n");

    if (!subject || subject.length > 255) {
      flash(req, "error", "Indique um assunto (máx. 255 caracteres).");
      return res.redirect("/settings/email");
    }

    if (!body.trim()) {
      flash(req, "error", "O texto do email não pode estar vazio.");
      return res.redirect("/settings/email");
    }

    await emailService.saveSettings({
      welcome_enabled: req.body.welcome_enabled ? 1 : 0,
      welcome_subject: subject,
      welcome_body: body,
    });
    flash(req, "success", "Email de boas-vindas atualizado.");
    return res.redirect("/settings/email");
  }),
);

app.post(
  "/settings/email/dues",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const subject = String(req.body.dues_subject || "").trim();
    const body = String(req.body.dues_body || "").replace(/\r\n/g, "\n");

    if (!subject || subject.length > 255 || !body.trim()) {
      flash(req, "error", "Indique o assunto (máx. 255 caracteres) e a mensagem do aviso.");
      return res.redirect("/settings/email");
    }

    await emailService.saveSettings({ dues_subject: subject, dues_body: body });
    flash(req, "success", "Aviso de cotas atualizado.");
    return res.redirect("/settings/email");
  }),
);

app.post(
  "/settings/email/documents/:kind",
  requireAdmin,
  uploadClubDocument,
  asyncRoute(async (req, res) => {
    const document = CLUB_DOCUMENTS.find((item) => item.kind === req.params.kind);
    if (!document || !req.file) {
      if (req.file) {
        fs.unlink(req.file.path, () => {});
      }
      flash(req, "error", "Selecione o ficheiro do documento.");
      return res.redirect("/settings/email");
    }

    const saved = await saveClubDocument(document, req.file);
    flash(req, saved ? "success" : "error", saved ? `${document.label}: documento guardado.` : "O documento tem de ser PDF, Word ou ODT.");
    return res.redirect("/settings/email");
  }),
);

app.post(
  "/settings/email/attachments",
  requireAdmin,
  uploadEmailAttachments,
  asyncRoute(async (req, res) => {
    if (!req.files || req.files.length === 0) {
      flash(req, "error", "Selecione pelo menos um ficheiro.");
      return res.redirect("/settings/email");
    }

    await saveEmailAttachments(req.files);
    flash(req, "success", req.files.length === 1 ? "Anexo adicionado." : `${req.files.length} anexos adicionados.`);
    return res.redirect("/settings/email");
  }),
);

app.get(
  "/settings/email/attachments/:id",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const attachmentId = parseInteger(req.params.id);
    const [[attachment]] = await pool.execute("SELECT * FROM email_attachments WHERE id = ?", [attachmentId]);
    if (!attachment) {
      return res.status(404).end();
    }
    return res.download(path.join(emailAttachmentsDir, path.basename(attachment.file_name)), attachment.original_name);
  }),
);

app.post(
  "/settings/email/attachments/:id/delete",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const removed = await removeEmailAttachment(parseInteger(req.params.id));
    flash(req, removed ? "success" : "error", removed ? "Anexo removido." : "Anexo não encontrado.");
    return res.redirect("/settings/email");
  }),
);

app.post(
  "/settings/email/test",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const to = String(req.body.test_email || "").trim();
    if (!isValidEmail(to)) {
      flash(req, "error", "Indique um email válido para o teste.");
      return res.redirect("/settings/email");
    }

    try {
      await emailService.sendTest(to);
      flash(req, "success", `Email de teste enviado para ${to}.`);
    } catch (error) {
      console.error("Erro ao enviar email de teste:", error);
      flash(req, "error", `Falha no envio: ${error.message}`);
    }
    return res.redirect("/settings/email");
  }),
);
app.get(
  "/settings/whatsapp",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const settings = await whatsappService.getSettings();
    res.render("settings-whatsapp", {
      title: "Configuração do WhatsApp",
      settings,
      placeholders: WHATSAPP_PLACEHOLDERS,
      preview: whatsappService.preview(settings, res.locals.money),
    });
  }),
);

app.post(
  "/settings/whatsapp",
  requireAdmin,
  asyncRoute(async (req, res) => {
    try {
      await whatsappService.saveSettings(req.body);
      flash(req, "success", "Mensagens do WhatsApp atualizadas.");
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw error;
      }
      flash(req, "error", error.message);
    }
    return res.redirect("/settings/whatsapp");
  }),
);

app.get(
  "/settings/facebook",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const settings = await facebookService.getSettings();
    res.render("settings-facebook", {
      title: "Configuração do Facebook",
      settings,
      hasToken: Boolean(settings.page_access_token),
      configured: facebookService.isConfigured(settings),
      placeholders: FACEBOOK_PLACEHOLDERS,
      defaultApiVersion: DEFAULT_API_VERSION,
      preview: facebookService.preview(settings),
      birthdays: await facebookService.upcomingBirthdays(),
      posts: await facebookService.recentPosts(),
    });
  }),
);

app.post(
  "/settings/facebook/page",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const pageId = String(req.body.page_id || "").trim();
    const token = String(req.body.page_access_token || "").trim();

    if (pageId && !/^\d{1,40}$/.test(pageId)) {
      flash(req, "error", "O ID da página só pode ter algarismos.");
      return res.redirect("/settings/facebook");
    }

    const apiVersion = String(req.body.api_version || "").trim();
    if (apiVersion && !/^v\d{1,3}\.\d$/.test(apiVersion)) {
      flash(req, "error", "A versão da API tem de ter o formato v27.0.");
      return res.redirect("/settings/facebook");
    }

    // The default is stored as NULL, so it follows future updates of the application.
    const patch = { page_id: pageId || null, api_version: apiVersion && apiVersion !== DEFAULT_API_VERSION ? apiVersion : null };
    // Keep the stored token unless a new one is typed or removal is requested.
    if (req.body.clear_token) {
      patch.page_access_token = null;
    } else if (token) {
      patch.page_access_token = token;
    }

    await facebookService.saveSettings(patch);
    flash(req, "success", "Ligação ao Facebook atualizada.");
    return res.redirect("/settings/facebook");
  }),
);

app.post(
  "/settings/facebook/birthday",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const message = String(req.body.birthday_message || "").replace(/\r\n/g, "\n").trim();
    const hour = parseInteger(req.body.birthday_hour, 9);

    if (!message || message.length > 5000) {
      flash(req, "error", "Indique a mensagem de aniversário (máx. 5000 caracteres).");
      return res.redirect("/settings/facebook");
    }

    if (hour < 0 || hour > 23) {
      flash(req, "error", "Indique uma hora válida.");
      return res.redirect("/settings/facebook");
    }

    await facebookService.saveSettings({
      birthday_enabled: req.body.birthday_enabled ? 1 : 0,
      birthday_hour: hour,
      birthday_include_photo: req.body.birthday_include_photo ? 1 : 0,
      birthday_message: message,
    });
    flash(req, "success", "Publicação de aniversário atualizada.");
    return res.redirect("/settings/facebook");
  }),
);

app.post(
  "/settings/facebook/test",
  requireAdmin,
  asyncRoute(async (req, res) => {
    try {
      const pageName = await facebookService.testConnection();
      flash(req, "success", `Ligação válida à página "${pageName}".`);
    } catch (error) {
      flash(req, "error", `Falha na ligação ao Facebook: ${error.message}`);
    }
    return res.redirect("/settings/facebook");
  }),
);

app.post(
  "/settings/facebook/birthday/:memberId/publish",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const result = await facebookService.publishMember(parseInteger(req.params.memberId));
    const messages = {
      published: "Aniversário publicado no Facebook.",
      skipped: "Este aniversário já foi publicado ou está a ser publicado.",
      "not-configured": "Configure primeiro a ligação à página do Facebook.",
      "not-eligible": "O sócio não faz anos hoje, está inativo ou não autorizou a publicação.",
      failed: `O Facebook recusou a publicação: ${result.message}`,
      uncertain: `Sem confirmação do Facebook (${result.message}). Verifique a página antes de repetir.`,
    };
    flash(req, result.status === "published" ? "success" : "error", messages[result.status]);
    return res.redirect("/settings/facebook");
  }),
);


app.get(
  "/dashboard",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const [[stats]] = await pool.execute(
      `SELECT COUNT(*) AS sales_count, COALESCE(SUM(total_amount), 0) AS total_amount
       FROM sales
       WHERE status = 'completed'
         AND created_at >= CURDATE()
         AND created_at < DATE_ADD(CURDATE(), INTERVAL 1 DAY)`,
    );
    const [topProducts] = await pool.execute(
      `SELECT si.product_name, SUM(si.quantity) AS quantity, SUM(si.line_total) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       WHERE s.status = 'completed'
         AND s.created_at >= CURDATE()
         AND s.created_at < DATE_ADD(CURDATE(), INTERVAL 1 DAY)
       GROUP BY si.product_name
       ORDER BY quantity DESC
       LIMIT 5`,
    );
    const [lowStock] = await pool.execute(
      `SELECT p.*, c.name AS category_name
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       WHERE p.deleted_at IS NULL AND p.active = 1 AND p.stock <= p.low_stock_threshold
       ORDER BY p.stock ASC, p.name ASC
       LIMIT 8`,
    );

    res.render("dashboard", {
      title: "Dashboard",
      stats,
      topProducts,
      lowStock,
    });
  }),
);

app.get(
  "/products",
  requireAuth,
  asyncRoute(async (req, res) => renderProductIndex(req, res, null)),
);

app.get(
  "/bar-products",
  requireAuth,
  asyncRoute(async (req, res) => renderProductIndex(req, res, "bar")),
);

app.get(
  "/merchandising",
  requireAuth,
  asyncRoute(async (req, res) => renderProductIndex(req, res, "merchandising")),
);

app.get(
  "/products/new",
  requireAdmin,
  (req, res) => {
    res.redirect("/bar-products/new");
  },
);

app.get(
  "/bar-products/new",
  requireAdmin,
  asyncRoute(async (req, res) => {
    return renderProductForm(req, res, {
      title: "Novo produto de Bar",
      product: null,
      image: null,
      action: "/bar-products",
      productType: "bar",
      returnPath: "/bar-products",
    });
  }),
);

app.post(
  "/bar-products",
  requireAdmin,
  uploadProductImage,
  asyncRoute(async (req, res) => {
    const product = buildProductFromRequest(req, "bar");

    if (!product.categoryId || !product.name || !product.referenceCode || product.price < 0 || product.stock < 0) {
      if (req.file) {
        deleteUpload(req.file.filename);
      }
      flash(req, "error", "Preencha os campos obrigatorios do produto.");
      return res.redirect("/bar-products/new");
    }

    const [result] = await pool.execute(
      `INSERT INTO products
        (category_id, name, product_type, size, short_description, reference_code, price, stock, low_stock_threshold, active, available_for_sale)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        product.categoryId,
        product.name,
        product.productType,
        product.size,
        product.shortDescription,
        product.referenceCode,
        product.price,
        product.stock,
        product.lowStockThreshold,
        product.active,
        product.availableForSale,
      ],
    );

    if (req.file) {
      await saveProductImage(result.insertId, req.file);
    }

    if (product.stock > 0) {
      await pool.execute(
        `INSERT INTO stock_movements
          (product_id, user_id, type, quantity_change, quantity_before, quantity_after, reason)
         VALUES (?, ?, 'entry', ?, 0, ?, ?)`,
        [result.insertId, req.session.user.id, product.stock, product.stock, "Stock inicial"],
      );
    }

    flash(req, "success", "Produto criado com sucesso.");
    return res.redirect("/bar-products");
  }),
);

app.get(
  "/merchandising/new",
  requireAdmin,
  asyncRoute(async (req, res) => {
    return renderProductForm(req, res, {
      title: "Novo produto de Merchandising",
      product: null,
      image: null,
      action: "/merchandising",
      productType: "merchandising",
      returnPath: "/merchandising",
    });
  }),
);

app.post(
  "/merchandising",
  requireAdmin,
  uploadProductImage,
  asyncRoute(async (req, res) => {
    const product = buildProductFromRequest(req, "merchandising");

    if (!product.categoryId || !product.name || !product.referenceCode || product.price < 0 || product.stock < 0 || !product.size) {
      if (req.file) {
        deleteUpload(req.file.filename);
      }
      flash(req, "error", "Preencha os campos obrigatorios do produto (inclui tamanho).");
      return res.redirect("/merchandising/new");
    }

    const [result] = await pool.execute(
      `INSERT INTO products
        (category_id, name, product_type, size, short_description, reference_code, price, stock, low_stock_threshold, active, available_for_sale)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        product.categoryId,
        product.name,
        product.productType,
        product.size,
        product.shortDescription,
        product.referenceCode,
        product.price,
        product.stock,
        product.lowStockThreshold,
        product.active,
        product.availableForSale,
      ],
    );

    if (req.file) {
      await saveProductImage(result.insertId, req.file);
    }

    if (product.stock > 0) {
      await pool.execute(
        `INSERT INTO stock_movements
          (product_id, user_id, type, quantity_change, quantity_before, quantity_after, reason)
         VALUES (?, ?, 'entry', ?, 0, ?, ?)`,
        [result.insertId, req.session.user.id, product.stock, product.stock, "Stock inicial"],
      );
    }

    flash(req, "success", "Produto criado com sucesso.");
    return res.redirect("/merchandising");
  }),
);

app.get(
  "/products/:id/edit",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const [products] = await pool.execute("SELECT * FROM products WHERE id = ? AND deleted_at IS NULL", [req.params.id]);
    const product = products[0];

    if (!product) {
      return res.status(404).render("error", { title: "Produto não encontrado", message: "O produto indicado não existe." });
    }

    const [images] = await pool.execute("SELECT * FROM product_images WHERE product_id = ? AND is_primary = 1 LIMIT 1", [
      product.id,
    ]);

    return res.render("products/form", {
      title: "Editar produto",
      product,
      image: images[0] || null,
      categories: await getActiveCategories(product.product_type),
      action: `/products/${product.id}`,
      productType: null,
      returnPath: product.product_type === "merchandising" ? "/merchandising" : "/bar-products",
    });
  }),
);

app.post(
  "/products/:id",
  requireAdmin,
  uploadProductImage,
  asyncRoute(async (req, res) => {
    const productId = parseInteger(req.params.id);
    const product = {
      categoryId: parseInteger(req.body.category_id),
      name: String(req.body.name || "").trim(),
      productType: ["bar", "merchandising"].includes(req.body.product_type) ? req.body.product_type : "bar",
      size: String(req.body.size || "").trim() || null,
      shortDescription: String(req.body.short_description || "").trim(),
      referenceCode: String(req.body.reference_code || "").trim().toUpperCase(),
      price: parseNumber(req.body.price),
      stock: parseInteger(req.body.stock),
      lowStockThreshold: parseInteger(req.body.low_stock_threshold, 5),
      active: req.body.active ? 1 : 0,
      availableForSale: req.body.available_for_sale ? 1 : 0,
    };

    if (
      !product.categoryId ||
      !product.name ||
      !product.referenceCode ||
      product.price < 0 ||
      product.stock < 0 ||
      (product.productType === "merchandising" && !product.size)
    ) {
      if (req.file) {
        deleteUpload(req.file.filename);
      }
      flash(req, "error", "Preencha os campos obrigatorios do produto.");
      return res.redirect(`/products/${productId}/edit`);
    }

    const [[currentProduct]] = await pool.execute("SELECT stock FROM products WHERE id = ? AND deleted_at IS NULL", [productId]);

    if (!currentProduct) {
      if (req.file) {
        deleteUpload(req.file.filename);
      }
      return res.status(404).render("error", { title: "Produto não encontrado", message: "O produto indicado não existe." });
    }

    await pool.execute(
      `UPDATE products
       SET category_id = ?, name = ?, product_type = ?, size = ?, short_description = ?, reference_code = ?, price = ?,
           stock = ?, low_stock_threshold = ?, active = ?, available_for_sale = ?
       WHERE id = ? AND deleted_at IS NULL`,
      [
        product.categoryId,
        product.name,
        product.productType,
        product.size,
        product.shortDescription,
        product.referenceCode,
        product.price,
        product.stock,
        product.lowStockThreshold,
        product.active,
        product.availableForSale,
        productId,
      ],
    );

    if (currentProduct.stock !== product.stock) {
      await pool.execute(
        `INSERT INTO stock_movements
          (product_id, user_id, type, quantity_change, quantity_before, quantity_after, reason)
         VALUES (?, ?, 'manual_adjustment', ?, ?, ?, ?)`,
        [
          productId,
          req.session.user.id,
          product.stock - currentProduct.stock,
          currentProduct.stock,
          product.stock,
          "Correção manual na ficha do produto",
        ],
      );
    }

    if (req.body.remove_image === "1") {
      await removeProductImages(productId);
    }

    if (req.file) {
      await saveProductImage(productId, req.file);
    }

    flash(req, "success", "Produto atualizado com sucesso.");
    return res.redirect("/products");
  }),
);

app.post(
  "/products/:id/delete",
  requireAdmin,
  asyncRoute(async (req, res) => {
    await pool.execute("UPDATE products SET deleted_at = NOW(), active = 0, available_for_sale = 0 WHERE id = ?", [req.params.id]);
    flash(req, "success", "Produto removido da listagem.");
    res.redirect("/products");
  }),
);

app.get(
  "/categories",
  requireAdmin,
  (req, res) => res.redirect("/categories/bar"),
);

async function renderCategories(req, res, scope) {
  const normalizedScope = scope === "merchandising" ? "merchandising" : "bar";

  const [categories] = await pool.execute(
    `SELECT c.*, COUNT(p.id) AS product_count
     FROM categories c
     LEFT JOIN products p
       ON p.category_id = c.id AND p.deleted_at IS NULL AND p.product_type = ?
     WHERE c.scope = ?
     GROUP BY c.id
     ORDER BY c.name`,
    [normalizedScope, normalizedScope],
  );

  res.render(normalizedScope === "merchandising" ? "categories-merchandising" : "categories-bar", { title: "Categorias", categories });
}

app.get(
  "/categories/bar",
  requireAdmin,
  asyncRoute(async (req, res) => renderCategories(req, res, "bar")),
);

app.get(
  "/categories/merchandising",
  requireAdmin,
  asyncRoute(async (req, res) => renderCategories(req, res, "merchandising")),
);

app.post(
  "/categories",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const name = String(req.body.name || "").trim();
    const description = String(req.body.description || "").trim();
    const scope = req.body.scope === "merchandising" ? "merchandising" : "bar";

    if (!name) {
      flash(req, "error", "Indique o nome da categoria.");
      return res.redirect(scope === "merchandising" ? "/categories/merchandising" : "/categories/bar");
    }

    await pool.execute("INSERT INTO categories (name, description, scope, active) VALUES (?, ?, ?, 1)", [name, description, scope]);
    flash(req, "success", "Categoria criada.");
    return res.redirect(scope === "merchandising" ? "/categories/merchandising" : "/categories/bar");
  }),
);

app.post(
  "/categories/:id",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const name = String(req.body.name || "").trim();
    const description = String(req.body.description || "").trim();
    const active = req.body.active ? 1 : 0;
    const scope = req.body.scope === "merchandising" ? "merchandising" : "bar";

    if (!name) {
      flash(req, "error", "Indique o nome da categoria.");
      return res.redirect(scope === "merchandising" ? "/categories/merchandising" : "/categories/bar");
    }

    await pool.execute("UPDATE categories SET name = ?, description = ?, scope = ?, active = ? WHERE id = ?", [
      name,
      description,
      scope,
      active,
      req.params.id,
    ]);
    flash(req, "success", "Categoria atualizada.");
    return res.redirect(scope === "merchandising" ? "/categories/merchandising" : "/categories/bar");
  }),
);

app.post(
  "/categories/:id/delete",
  requireAdmin,
  asyncRoute(async (req, res) => {
    await pool.execute("UPDATE categories SET active = 0 WHERE id = ?", [req.params.id]);
    flash(req, "success", "Categoria inativada.");
    res.redirect(req.get("Referrer") || "/categories/bar");
  }),
);

async function renderStock(req, res, defaults = {}) {
  const filters = normalizeStockReportFilters(req.query, defaults);
  const queryString = preserveStockReportQuery(filters);
  const productFilters = stockProductFilters(filters);
  const movementFilters = stockMovementFilters(filters);
  const movementAction = filters.area === "merchandising" ? "/stock/merchandising/movements" : "/stock/movements";

  const [categories] = await pool.execute(
    `SELECT id, name, scope
     FROM categories
     WHERE active = 1 ${filters.area !== "all" ? "AND scope = ?" : ""}
     ORDER BY scope, name`,
    filters.area !== "all" ? [filters.area] : [],
  );

  const [products] = await pool.execute(
    `SELECT p.*, c.name AS category_name,
            CASE
              WHEN p.stock <= 0 THEN 'out'
              WHEN p.stock <= p.low_stock_threshold THEN 'low'
              ELSE 'ok'
            END AS stock_status,
            (p.stock * p.price) AS stock_value
     FROM products p
     INNER JOIN categories c ON c.id = p.category_id
     ${productFilters.where}
     ORDER BY (p.stock <= 0) DESC, (p.stock <= p.low_stock_threshold) DESC, p.name ASC`,
    productFilters.params,
  );

  const [movements] = await pool.execute(
    `SELECT sm.*, p.name AS product_name, p.product_type, u.name AS user_name
     FROM stock_movements sm
     LEFT JOIN products p ON p.id = sm.product_id
     INNER JOIN users u ON u.id = sm.user_id
     ${movementFilters.where}
     ORDER BY sm.created_at DESC
     LIMIT 200`,
    movementFilters.params,
  );

  const [[summary]] = await pool.execute(
    `SELECT
       COUNT(*) AS products_count,
       SUM(CASE WHEN p.stock <= 0 THEN 1 ELSE 0 END) AS out_count,
       SUM(CASE WHEN p.stock > 0 AND p.stock <= p.low_stock_threshold THEN 1 ELSE 0 END) AS low_count,
       COALESCE(SUM(p.stock), 0) AS total_units,
       COALESCE(SUM(p.stock * p.price), 0) AS stock_value
     FROM products p
     ${productFilters.where}`,
    productFilters.params,
  );

  const [movementByType] = await pool.execute(
    `SELECT sm.type, COUNT(*) AS movements_count, COALESCE(SUM(ABS(sm.quantity_change)), 0) AS units
     FROM stock_movements sm
     LEFT JOIN products p ON p.id = sm.product_id
     ${movementFilters.where}
     GROUP BY sm.type
     ORDER BY units DESC`,
    movementFilters.params,
  );

  const lowStock = products.filter((product) => product.stock_status !== "ok").slice(0, 12);
  const maxShortage = Math.max(
    0,
    ...lowStock.map((product) => Math.max(0, Number(product.low_stock_threshold || 0) - Number(product.stock || 0))),
  );
  const lowStockRank = lowStock.map((product) => {
    const shortage = Math.max(0, Number(product.low_stock_threshold || 0) - Number(product.stock || 0));
    return {
      ...product,
      shortage,
      percent: makePercent(shortage || 1, maxShortage || 1),
    };
  });

  res.render("stock", {
    title: filters.area === "merchandising" ? "Stock Merchandising" : "Stock",
    filters,
    queryString,
    categories,
    exportLink: (type) => stockExportLink(type, queryString),
    movementAction,
    products,
    movements,
    summary,
    movementByType: decorateReportRows(movementByType, "units"),
    lowStockRank,
  });
}

app.get(
  "/stock",
  requireAdmin,
  asyncRoute(async (req, res) => renderStock(req, res)),
);

app.get(
  "/stock/merchandising",
  requireAdmin,
  asyncRoute(async (req, res) => renderStock(req, res, { area: "merchandising" })),
);

async function handleStockMovement(req, res, options = {}) {
  const productId = parseInteger(req.body.product_id);
  const type = String(req.body.type || "");
  const quantityInput = parseInteger(req.body.quantity);
  const reason = String(req.body.reason || "").trim();
  const allowedTypes = ["entry", "manual_adjustment", "waste"];
  const returnPath = options.returnPath || "/stock";

  if (!productId || !allowedTypes.includes(type) || quantityInput === 0) {
    flash(req, "error", "Indique produto, tipo e quantidade.");
    return res.redirect(returnPath);
  }

  const delta = type === "entry" ? Math.abs(quantityInput) : type === "waste" ? -Math.abs(quantityInput) : quantityInput;
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();
    const typeFilter = options.productType ? "AND product_type = ?" : "";
    const params = options.productType ? [productId, options.productType] : [productId];
    const [[product]] = await connection.execute(
      `SELECT id, stock FROM products WHERE id = ? AND deleted_at IS NULL ${typeFilter} FOR UPDATE`,
      params,
    );

    if (!product) {
      throw new Error("Produto não encontrado.");
    }

    const quantityBefore = product.stock;
    const quantityAfter = quantityBefore + delta;

    if (quantityAfter < 0) {
      throw new Error("O movimento deixaria o stock negativo.");
    }

    await connection.execute("UPDATE products SET stock = ? WHERE id = ?", [quantityAfter, productId]);
    await connection.execute(
      `INSERT INTO stock_movements
        (product_id, user_id, type, quantity_change, quantity_before, quantity_after, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [productId, req.session.user.id, type, delta, quantityBefore, quantityAfter, reason],
    );
    await connection.commit();
    flash(req, "success", "Movimento de stock registado.");
  } catch (error) {
    await connection.rollback();
    flash(req, "error", error.message);
  } finally {
    connection.release();
  }

  return res.redirect(returnPath);
}

app.post(
  "/stock/movements",
  requireAdmin,
  asyncRoute(async (req, res) => handleStockMovement(req, res, { returnPath: "/stock" })),
);

app.post(
  "/stock/merchandising/movements",
  requireAdmin,
  asyncRoute(async (req, res) => handleStockMovement(req, res, { returnPath: "/stock/merchandising", productType: "merchandising" })),
);

app.get(
  "/stock/export/:type",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const filters = normalizeStockReportFilters(req.query);
    const productFilters = stockProductFilters(filters);
    const movementFilters = stockMovementFilters(filters);
    const type = String(req.params.type || "");
    const exports = {
      products: {
        filename: "stock-produtos.csv",
        columns: [
          { key: "name", label: "Produto" },
          { key: "reference_code", label: "Referencia" },
          { key: "product_type", label: "Area" },
          { key: "category_name", label: "Categoria" },
          { key: "stock", label: "Stock" },
          { key: "low_stock_threshold", label: "Alerta" },
          { key: "price", label: "Preco" },
          { key: "stock_value", label: "Valor stock" },
        ],
        sql: `SELECT p.name, p.reference_code, p.product_type, c.name AS category_name,
                     p.stock, p.low_stock_threshold, p.price, (p.stock * p.price) AS stock_value
              FROM products p
              INNER JOIN categories c ON c.id = p.category_id
              ${productFilters.where}
              ORDER BY p.name ASC`,
        params: productFilters.params,
      },
      movements: {
        filename: "stock-movimentos.csv",
        columns: [
          { key: "created_at", label: "Data" },
          { key: "product_name", label: "Produto" },
          { key: "type", label: "Tipo" },
          { key: "quantity_change", label: "Movimento" },
          { key: "quantity_before", label: "Antes" },
          { key: "quantity_after", label: "Depois" },
          { key: "user_name", label: "Utilizador" },
          { key: "reason", label: "Motivo" },
        ],
        sql: `SELECT sm.created_at, p.name AS product_name, sm.type, sm.quantity_change,
                     sm.quantity_before, sm.quantity_after, u.name AS user_name, sm.reason
              FROM stock_movements sm
              LEFT JOIN products p ON p.id = sm.product_id
              INNER JOIN users u ON u.id = sm.user_id
              ${movementFilters.where}
              ORDER BY sm.created_at DESC`,
        params: movementFilters.params,
      },
    };

    const definition = exports[type];
    if (!definition) {
      return res.redirect("/stock");
    }

    const [rows] = await pool.execute(definition.sql, definition.params);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${definition.filename}"`);
    return res.send(rowsToCsv(definition.columns, rows));
  }),
);

app.get(
  "/tables",
  requireAuth,
  asyncRoute(async (req, res) => {
    const [tables] = await pool.execute(
      `SELECT bt.*, open_orders.id AS order_id, open_orders.opened_at, open_orders.user_name,
              COALESCE(order_totals.total_amount, 0) AS total_amount,
              COALESCE(order_totals.items_count, 0) AS items_count
       FROM bar_tables bt
       LEFT JOIN (
        SELECT table_orders.id, table_orders.table_id, table_orders.opened_at, users.name AS user_name
        FROM table_orders
        INNER JOIN users ON users.id = table_orders.user_id
        WHERE table_orders.status = 'open'
       ) open_orders ON open_orders.table_id = bt.id
       LEFT JOIN (
        SELECT table_order_id, SUM(quantity * unit_price) AS total_amount, SUM(quantity) AS items_count
        FROM table_order_items
        GROUP BY table_order_id
       ) order_totals ON order_totals.table_order_id = open_orders.id
       WHERE bt.deleted_at IS NULL
       ORDER BY bt.name ASC`,
    );

    // Items of every open account, so the close dialog can show what was consumed.
    const [openItems] = await pool.execute(
      `SELECT toi.table_order_id, toi.product_name, SUM(toi.quantity) AS quantity, toi.unit_price,
              SUM(toi.quantity * toi.unit_price) AS line_total
       FROM table_order_items toi
       INNER JOIN table_orders o ON o.id = toi.table_order_id AND o.status = 'open'
       GROUP BY toi.table_order_id, toi.product_name, toi.unit_price
       ORDER BY toi.table_order_id, MIN(toi.id)`,
    );
    const itemsByOrder = {};
    for (const item of openItems) {
      (itemsByOrder[item.table_order_id] ||= []).push({
        name: item.product_name,
        quantity: Number(item.quantity),
        total: Number(item.line_total),
      });
    }
    for (const table of tables) {
      table.items = table.order_id ? itemsByOrder[table.order_id] || [] : [];
    }

    const activePaymentMethods = await paymentMethods.getActivePaymentMethods();
    const cashMethodId = await paymentMethods.getCashPaymentMethodId();

    res.render("tables/index", { title: "Contas individuais", tables, paymentMethods: activePaymentMethods, cashMethodId });
  }),
);

app.post(
  "/tables",
  requireAuth,
  asyncRoute(async (req, res) => {
    const name = String(req.body.name || "").trim();
    const location = String(req.body.location || "").trim();
    const capacity = Math.max(1, parseInteger(req.body.capacity, 4));

    if (!name) {
      flash(req, "error", "Indique o nome da conta.");
      return res.redirect("/tables");
    }

    const [[duplicate]] = await pool.execute("SELECT id FROM bar_tables WHERE name = ? AND deleted_at IS NULL LIMIT 1", [name]);
    if (duplicate) {
      flash(req, "error", "Já existe uma conta com este nome.");
      return res.redirect("/tables");
    }

    await pool.execute("INSERT INTO bar_tables (name, location, capacity, active) VALUES (?, ?, ?, 1)", [
      name,
      location,
      capacity,
    ]);
    flash(req, "success", "Conta criada.");
    return res.redirect("/tables");
  }),
);

app.post(
  "/tables/:id",
  requireAuth,
  asyncRoute(async (req, res) => {
    const tableId = parseInteger(req.params.id);
    const name = String(req.body.name || "").trim();
    // Zone/seats are no longer shown in the form: keep stored values when not sent.
    const location = req.body.location === undefined ? null : String(req.body.location).trim();
    const capacity = req.body.capacity === undefined ? null : Math.max(1, parseInteger(req.body.capacity, 4));

    if (!name) {
      flash(req, "error", "Indique o nome da conta.");
      return res.redirect("/tables");
    }

    const [[duplicate]] = await pool.execute(
      "SELECT id FROM bar_tables WHERE name = ? AND id != ? AND deleted_at IS NULL LIMIT 1",
      [name, tableId],
    );
    if (duplicate) {
      flash(req, "error", "Já existe uma conta com este nome.");
      return res.redirect("/tables");
    }

    await pool.execute(
      "UPDATE bar_tables SET name = ?, location = COALESCE(?, location), capacity = COALESCE(?, capacity) WHERE id = ? AND deleted_at IS NULL",
      [name, location, capacity, tableId],
    );
    flash(req, "success", "Conta atualizada.");
    return res.redirect("/tables");
  }),
);

app.post(
  "/tables/:id/delete",
  requireAuth,
  asyncRoute(async (req, res) => {
    const tableId = parseInteger(req.params.id);
    const [[openOrder]] = await pool.execute("SELECT id FROM table_orders WHERE table_id = ? AND status = 'open' LIMIT 1", [
      tableId,
    ]);

    if (openOrder) {
      flash(req, "error", "Feche ou cancele a conta antes de a apagar.");
      return res.redirect("/tables");
    }

    const [[usage]] = await pool.execute(
      `SELECT
         (SELECT COUNT(*) FROM table_orders WHERE table_id = ?) AS orders_count,
         (SELECT COUNT(*) FROM sales WHERE table_id = ?) AS sales_count`,
      [tableId, tableId],
    );

    if (Number(usage.orders_count) === 0 && Number(usage.sales_count) === 0) {
      await pool.execute("DELETE FROM bar_tables WHERE id = ?", [tableId]);
    } else {
      // Keep the row so past sales and receipts still show the account name.
      await pool.execute("UPDATE bar_tables SET deleted_at = NOW() WHERE id = ? AND deleted_at IS NULL", [tableId]);
    }

    flash(req, "success", "Conta apagada.");
    return res.redirect("/tables");
  }),
);

app.post(
  "/tables/:id/open",
  requireAuth,
  asyncRoute(async (req, res) => {
    const tableId = parseInteger(req.params.id);
    const [[table]] = await pool.execute("SELECT id FROM bar_tables WHERE id = ? AND deleted_at IS NULL", [tableId]);

    if (!table) {
      flash(req, "error", "Conta não encontrada.");
      return res.redirect("/tables");
    }

    const [[openOrder]] = await pool.execute("SELECT id FROM table_orders WHERE table_id = ? AND status = 'open' LIMIT 1", [
      tableId,
    ]);

    if (!openOrder) {
      await pool.execute("INSERT INTO table_orders (table_id, user_id, status) VALUES (?, ?, 'open')", [
        tableId,
        req.session.user.id,
      ]);
    }

    return res.redirect(`/tables/${tableId}`);
  }),
);

app.get(
  "/tables/:id",
  requireAuth,
  asyncRoute(async (req, res) => {
    const tableId = parseInteger(req.params.id);
    const [tables] = await pool.execute("SELECT * FROM bar_tables WHERE id = ? AND deleted_at IS NULL", [tableId]);
    const table = tables[0];

    if (!table) {
      flash(req, "error", "Conta não encontrada.");
      return res.redirect("/tables");
    }

    const [orders] = await pool.execute(
      `SELECT table_orders.*, users.name AS user_name
       FROM table_orders
       INNER JOIN users ON users.id = table_orders.user_id
       WHERE table_orders.table_id = ? AND table_orders.status = 'open'
       LIMIT 1`,
      [tableId],
    );
    const order = orders[0];

    if (!order) {
      flash(req, "error", "Abra a conta antes de adicionar produtos.");
      return res.redirect("/tables");
    }

    const [items] = await pool.execute(
      `SELECT *, quantity * unit_price AS line_total
       FROM table_order_items
       WHERE table_order_id = ?
       ORDER BY created_at ASC, id ASC`,
      [order.id],
    );
    const categories = await getActiveCategories("bar");
    const [products] = await pool.execute(
      `SELECT p.*, c.name AS category_name, pi.file_name AS image_file
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       LEFT JOIN product_images pi ON pi.product_id = p.id AND pi.is_primary = 1
       WHERE p.deleted_at IS NULL AND p.active = 1 AND p.available_for_sale = 1 AND p.product_type = 'bar'
       ORDER BY c.name ASC, p.name ASC`,
    );
    const activePaymentMethods = await paymentMethods.getActivePaymentMethods();
    const cashMethodId = await paymentMethods.getCashPaymentMethodId();
    const total = items.reduce((sum, item) => sum + Number(item.line_total), 0);

    return res.render("tables/show", {
      title: table.name,
      table,
      order,
      items,
      total,
      categories,
      products,
      paymentMethods: activePaymentMethods,
      cashMethodId,
    });
  }),
);

app.post(
  "/tables/orders/:orderId/items",
  requireAuth,
  asyncRoute(async (req, res) => {
    const orderId = parseInteger(req.params.orderId);
    const productId = parseInteger(req.body.product_id);
    const quantity = Math.max(1, parseInteger(req.body.quantity, 1));
    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();
      const [[order]] = await connection.execute("SELECT * FROM table_orders WHERE id = ? AND status = 'open' FOR UPDATE", [
        orderId,
      ]);

      if (!order) {
        throw new Error(req.t("Conta individual não encontrada."));
      }

      const [[product]] = await connection.execute(
        `SELECT id, name, price, stock
         FROM products
         WHERE id = ? AND deleted_at IS NULL AND active = 1 AND available_for_sale = 1`,
        [productId],
      );

      if (!product) {
        throw new Error(req.t("Produto indisponível."));
      }

      const [[existingItem]] = await connection.execute(
        "SELECT id, quantity FROM table_order_items WHERE table_order_id = ? AND product_id = ? FOR UPDATE",
        [orderId, productId],
      );
      const nextQuantity = (existingItem ? existingItem.quantity : 0) + quantity;

      if (nextQuantity > product.stock) {
        throw new Error(req.t("Stock insuficiente para {name}. Disponível: {stock}.", { name: product.name, stock: product.stock }));
      }

      if (existingItem) {
        await connection.execute("UPDATE table_order_items SET quantity = ? WHERE id = ?", [nextQuantity, existingItem.id]);
      } else {
        await connection.execute(
          `INSERT INTO table_order_items (table_order_id, product_id, product_name, unit_price, quantity)
           VALUES (?, ?, ?, ?, ?)`,
          [orderId, product.id, product.name, product.price, quantity],
        );
      }

      await connection.commit();
      return res.json({ ok: true });
    } catch (error) {
      await connection.rollback();
      return res.status(400).json({ ok: false, message: error.message });
    } finally {
      connection.release();
    }
  }),
);

app.post(
  "/tables/orders/:orderId/items/:itemId",
  requireAuth,
  asyncRoute(async (req, res) => {
    const orderId = parseInteger(req.params.orderId);
    const itemId = parseInteger(req.params.itemId);
    const quantity = parseInteger(req.body.quantity);
    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();
      const [[order]] = await connection.execute("SELECT id FROM table_orders WHERE id = ? AND status = 'open' FOR UPDATE", [
        orderId,
      ]);

      if (!order) {
        throw new Error(req.t("Conta individual não encontrada."));
      }

      const [[item]] = await connection.execute(
        `SELECT toi.*, p.stock
         FROM table_order_items toi
         LEFT JOIN products p ON p.id = toi.product_id
         WHERE toi.id = ? AND toi.table_order_id = ?
         FOR UPDATE`,
        [itemId, orderId],
      );

      if (!item) {
        throw new Error(req.t("Produto não encontrado na conta."));
      }

      if (quantity <= 0) {
        await connection.execute("DELETE FROM table_order_items WHERE id = ?", [itemId]);
      } else {
        if (item.stock !== null && quantity > item.stock) {
          throw new Error(
            req.t("Stock insuficiente para {name}. Disponível: {stock}.", {
              name: item.product_name,
              stock: item.stock,
            }),
          );
        }

        await connection.execute("UPDATE table_order_items SET quantity = ? WHERE id = ?", [quantity, itemId]);
      }

      await connection.commit();
      return res.json({ ok: true });
    } catch (error) {
      await connection.rollback();
      return res.status(400).json({ ok: false, message: error.message });
    } finally {
      connection.release();
    }
  }),
);

app.post(
  "/tables/orders/:orderId/cancel",
  requireAuth,
  asyncRoute(async (req, res) => {
    const orderId = parseInteger(req.params.orderId);
    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();
      const [[order]] = await connection.execute("SELECT * FROM table_orders WHERE id = ? AND status = 'open' FOR UPDATE", [
        orderId,
      ]);

      if (!order) {
        throw new Error(req.t("Conta individual não encontrada."));
      }

      await connection.execute("UPDATE table_orders SET status = 'cancelled', closed_at = NOW() WHERE id = ?", [orderId]);
      await connection.commit();
      flash(req, "success", "Conta cancelada.");
      return res.redirect("/tables");
    } catch (error) {
      await connection.rollback();
      flash(req, "error", error.message);
      return res.redirect("/tables");
    } finally {
      connection.release();
    }
  }),
);

app.post(
  "/tables/orders/:orderId/close",
  requireAuth,
  asyncRoute(async (req, res) => {
    const orderId = parseInteger(req.params.orderId);
    const paymentMethodId = parseInteger(req.body.payment_method_id);
    const memberNumber = String(req.body.member_number || "").trim() || null;
    const memberName = String(req.body.member_name || "").trim() || null;
    const cashReceived = req.body.cash_received ? parseFloat(req.body.cash_received) : null;
    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();
      const [[order]] = await connection.execute(
        `SELECT table_orders.*, bar_tables.name AS table_name
         FROM table_orders
         INNER JOIN bar_tables ON bar_tables.id = table_orders.table_id
         WHERE table_orders.id = ? AND table_orders.status = 'open'
         FOR UPDATE`,
        [orderId],
      );

      if (!order) {
        throw new Error(req.t("Conta individual não encontrada."));
      }

      const [[paymentMethod]] = await connection.execute("SELECT id, code FROM payment_methods WHERE id = ? AND active = 1", [
        paymentMethodId,
      ]);

      if (!paymentMethod) {
        throw new Error(req.t("Método de pagamento inválido."));
      }

      const isCash = paymentMethod.code === "cash";

      const [items] = await connection.execute(
        "SELECT * FROM table_order_items WHERE table_order_id = ? ORDER BY id FOR UPDATE",
        [orderId],
      );

      if (items.length === 0) {
        throw new Error(req.t("A conta não tem produtos para fechar."));
      }

      let total = 0;
      const saleItems = [];

      for (const item of items) {
        const [[product]] = await connection.execute("SELECT id, stock FROM products WHERE id = ? FOR UPDATE", [item.product_id]);

        if (!product) {
          throw new Error(req.t("Produto removido: {name}.", { name: item.product_name }));
        }

        if (product.stock < item.quantity) {
          throw new Error(req.t("Stock insuficiente para {name}. Disponível: {stock}.", { name: item.product_name, stock: product.stock }));
        }

        const lineTotal = Number((Number(item.unit_price) * item.quantity).toFixed(2));
        total = Number((total + lineTotal).toFixed(2));
        saleItems.push({ ...item, product, lineTotal });
      }

      // Validate cash received amount
      if (isCash && cashReceived !== null && cashReceived < total) {
        throw new Error(req.t("Valor recebido insuficiente para o total da conta."));
      }

      const receiptNumber = generateReceiptNumber(brandConfig.receiptPrefixBar());
      const [saleResult] = await connection.execute(
        `INSERT INTO sales
          (receipt_number, user_id, payment_method_id, member_number, member_name, table_id, table_order_id, total_amount, cash_received)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [receiptNumber, req.session.user.id, paymentMethodId, memberNumber, memberName, order.table_id, orderId, total, isCash ? cashReceived : null],
      );
      const saleId = saleResult.insertId;

      for (const item of saleItems) {
        const quantityBefore = item.product.stock;
        const quantityAfter = quantityBefore - item.quantity;
        const [itemResult] = await connection.execute(
          `INSERT INTO sale_items
            (sale_id, product_id, product_name, unit_price, quantity, line_total)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [saleId, item.product_id, item.product_name, item.unit_price, item.quantity, item.lineTotal],
        );

        await connection.execute("UPDATE products SET stock = ? WHERE id = ?", [quantityAfter, item.product_id]);
        await connection.execute(
          `INSERT INTO stock_movements
            (product_id, user_id, sale_item_id, type, quantity_change, quantity_before, quantity_after, reason)
           VALUES (?, ?, ?, 'sale', ?, ?, ?, ?)`,
          [
            item.product_id,
            req.session.user.id,
            itemResult.insertId,
            -item.quantity,
            quantityBefore,
            quantityAfter,
            `Conta ${order.table_name} - venda ${receiptNumber}`,
          ],
        );
      }

      await connection.execute("UPDATE table_orders SET status = 'closed', closed_at = NOW() WHERE id = ?", [orderId]);
      await connection.commit();
      return res.json({ ok: true, saleId, redirect: `/pos/receipt/${saleId}` });
    } catch (error) {
      await connection.rollback();
      return res.status(400).json({ ok: false, message: error.message });
    } finally {
      connection.release();
    }
  }),
);

app.get(
  "/pos",
  requireAuth,
  asyncRoute(async (req, res) => {
    const categories = await getActiveCategories("bar");
    const [products] = await pool.execute(
      `SELECT p.*, c.name AS category_name, pi.file_name AS image_file
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       LEFT JOIN product_images pi ON pi.product_id = p.id AND pi.is_primary = 1
       WHERE p.deleted_at IS NULL AND p.active = 1 AND p.available_for_sale = 1 AND p.product_type = 'bar'
       ORDER BY c.name ASC, p.name ASC`,
    );
    const activePaymentMethods = await paymentMethods.getActivePaymentMethods();
    const cashMethodId = await paymentMethods.getCashPaymentMethodId();

    res.render("pos/index", {
      title: "Ponto de venda (Apenas Bar)",
      categories,
      products,
      paymentMethods: activePaymentMethods,
      cashMethodId,
    });
  }),
);

app.get(
  "/merchandising/sale",
  requireAuth,
  asyncRoute(async (req, res) => {
    const categories = await getActiveCategories("merchandising");
    const [products] = await pool.execute(
      `SELECT p.*, c.name AS category_name, pi.file_name AS image_file
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       LEFT JOIN product_images pi ON pi.product_id = p.id AND pi.is_primary = 1
       WHERE p.deleted_at IS NULL AND p.active = 1 AND p.available_for_sale = 1 AND p.product_type = 'merchandising'
       ORDER BY c.name ASC, p.name ASC`,
    );
    const activePaymentMethods = await paymentMethods.getActivePaymentMethods();
    const cashMethodId = await paymentMethods.getCashPaymentMethodId();

    res.render("merch/index", {
      title: "Venda de Merchandising",
      categories,
      products,
      paymentMethods: activePaymentMethods,
      cashMethodId,
    });
  }),
);

app.post(
  "/merchandising/sale",
  requireAuth,
  asyncRoute(async (req, res) => {
    const paymentMethodId = parseInteger(req.body.payment_method_id);
    const memberNumber = String(req.body.member_number || "").trim() || null;
    const memberName = String(req.body.member_name || "").trim() || null;
    const rawItems = Array.isArray(req.body.items) ? req.body.items : [];
    const itemMap = new Map();

    for (const item of rawItems) {
      const productId = parseInteger(item.product_id || item.productId);
      const quantity = parseInteger(item.quantity);

      if (productId && quantity > 0) {
        itemMap.set(productId, (itemMap.get(productId) || 0) + quantity);
      }
    }

    if (!paymentMethodId || itemMap.size === 0) {
      return res.status(400).json({ ok: false, message: req.t("Venda sem produtos ou método de pagamento.") });
    }

    if (!memberNumber || !memberName) {
      return res
        .status(400)
        .json({ ok: false, message: req.t("Nº sócio e nome do sócio são obrigatórios para vendas de merchandising.") });
    }

    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();

      const [[paymentMethod]] = await connection.execute("SELECT id FROM payment_methods WHERE id = ? AND active = 1", [
        paymentMethodId,
      ]);

      if (!paymentMethod) {
        throw new Error(req.t("Método de pagamento inválido."));
      }

      const saleItems = [];
      let total = 0;

      for (const [productId, quantity] of itemMap.entries()) {
        const [[product]] = await connection.execute(
          `SELECT id, name, price, stock, product_type
           FROM products
           WHERE id = ? AND deleted_at IS NULL AND active = 1 AND available_for_sale = 1
           FOR UPDATE`,
          [productId],
        );

        if (!product) {
          throw new Error(req.t("Um dos produtos já não está disponível."));
        }

        if (product.product_type !== "merchandising") {
          throw new Error(req.t("O produto {name} não pode ser vendido nesta vista de merchandising.", { name: product.name }));
        }

        if (product.stock < quantity) {
          throw new Error(req.t("Stock insuficiente para {name}. Disponível: {stock}.", { name: product.name, stock: product.stock }));
        }

        const lineTotal = Number((Number(product.price) * quantity).toFixed(2));
        total = Number((total + lineTotal).toFixed(2));
        saleItems.push({ product, quantity, lineTotal });
      }

      const receiptNumber = generateReceiptNumber(brandConfig.receiptPrefixMerchandising());
      const [saleResult] = await connection.execute(
        "INSERT INTO sales (receipt_number, user_id, payment_method_id, member_number, member_name, total_amount) VALUES (?, ?, ?, ?, ?, ?)",
        [receiptNumber, req.session.user.id, paymentMethodId, memberNumber, memberName, total],
      );
      const saleId = saleResult.insertId;

      for (const item of saleItems) {
        const quantityBefore = item.product.stock;
        const quantityAfter = quantityBefore - item.quantity;
        const [itemResult] = await connection.execute(
          `INSERT INTO sale_items
            (sale_id, product_id, product_name, unit_price, quantity, line_total)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [saleId, item.product.id, item.product.name, item.product.price, item.quantity, item.lineTotal],
        );

        await connection.execute("UPDATE products SET stock = ? WHERE id = ?", [quantityAfter, item.product.id]);
        await connection.execute(
          `INSERT INTO stock_movements
            (product_id, user_id, sale_item_id, type, quantity_change, quantity_before, quantity_after, reason)
           VALUES (?, ?, ?, 'sale', ?, ?, ?, ?)`,
          [
            item.product.id,
            req.session.user.id,
            itemResult.insertId,
            -item.quantity,
            quantityBefore,
            quantityAfter,
            `Venda ${receiptNumber}`,
          ],
        );
      }

      await connection.commit();
      return res.json({ ok: true, saleId, redirect: `/pos/receipt/${saleId}` });
    } catch (error) {
      await connection.rollback();
      return res.status(400).json({ ok: false, message: error.message });
    } finally {
      connection.release();
    }
  }),
);

app.post(
  "/pos/sale",
  requireAuth,
  asyncRoute(async (req, res) => {
    const paymentMethodId = parseInteger(req.body.payment_method_id);
    const memberNumber = String(req.body.member_number || "").trim() || null;
    const memberName = String(req.body.member_name || "").trim() || null;
    const rawItems = Array.isArray(req.body.items) ? req.body.items : [];
    const itemMap = new Map();

    for (const item of rawItems) {
      const productId = parseInteger(item.product_id || item.productId);
      const quantity = parseInteger(item.quantity);

      if (productId && quantity > 0) {
        itemMap.set(productId, (itemMap.get(productId) || 0) + quantity);
      }
    }

    if (!paymentMethodId || itemMap.size === 0) {
      return res.status(400).json({ ok: false, message: req.t("Venda sem produtos ou método de pagamento.") });
    }

    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();

      const [[paymentMethod]] = await connection.execute("SELECT id FROM payment_methods WHERE id = ? AND active = 1", [
        paymentMethodId,
      ]);

      if (!paymentMethod) {
        throw new Error(req.t("Método de pagamento inválido."));
      }

      const saleItems = [];
      let total = 0;

      for (const [productId, quantity] of itemMap.entries()) {
        const [[product]] = await connection.execute(
          `SELECT id, name, price, stock, product_type
           FROM products
           WHERE id = ? AND deleted_at IS NULL AND active = 1 AND available_for_sale = 1
           FOR UPDATE`,
          [productId],
        );

        if (!product) {
          throw new Error(req.t("Um dos produtos já não está disponível."));
        }

        if (product.product_type !== "bar") {
          throw new Error(req.t("O produto {name} não pode ser vendido no ponto de venda.", { name: product.name }));
        }

        if (product.stock < quantity) {
          throw new Error(req.t("Stock insuficiente para {name}. Disponível: {stock}.", { name: product.name, stock: product.stock }));
        }

        const lineTotal = Number((Number(product.price) * quantity).toFixed(2));
        total = Number((total + lineTotal).toFixed(2));
        saleItems.push({ product, quantity, lineTotal });
      }

      const receiptNumber = generateReceiptNumber(brandConfig.receiptPrefixBar());
      const [saleResult] = await connection.execute(
        "INSERT INTO sales (receipt_number, user_id, payment_method_id, member_number, member_name, total_amount) VALUES (?, ?, ?, ?, ?, ?)",
        [receiptNumber, req.session.user.id, paymentMethodId, memberNumber, memberName, total],
      );
      const saleId = saleResult.insertId;

      for (const item of saleItems) {
        const quantityBefore = item.product.stock;
        const quantityAfter = quantityBefore - item.quantity;
        const [itemResult] = await connection.execute(
          `INSERT INTO sale_items
            (sale_id, product_id, product_name, unit_price, quantity, line_total)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [saleId, item.product.id, item.product.name, item.product.price, item.quantity, item.lineTotal],
        );

        await connection.execute("UPDATE products SET stock = ? WHERE id = ?", [quantityAfter, item.product.id]);
        await connection.execute(
          `INSERT INTO stock_movements
            (product_id, user_id, sale_item_id, type, quantity_change, quantity_before, quantity_after, reason)
           VALUES (?, ?, ?, 'sale', ?, ?, ?, ?)`,
          [
            item.product.id,
            req.session.user.id,
            itemResult.insertId,
            -item.quantity,
            quantityBefore,
            quantityAfter,
            `Venda ${receiptNumber}`,
          ],
        );
      }

      await connection.commit();
      return res.json({ ok: true, saleId, redirect: `/pos/receipt/${saleId}` });
    } catch (error) {
      await connection.rollback();
      return res.status(400).json({ ok: false, message: error.message });
    } finally {
      connection.release();
    }
  }),
);

async function renderSale(req, res, saleId) {
  const [sales] = await pool.execute(
    `SELECT s.*, u.name AS user_name, pm.name AS payment_method, bt.name AS table_name
     FROM sales s
     INNER JOIN users u ON u.id = s.user_id
     INNER JOIN payment_methods pm ON pm.id = s.payment_method_id
     LEFT JOIN bar_tables bt ON bt.id = s.table_id
     WHERE s.id = ?`,
    [saleId],
  );
  const sale = sales[0];

  if (!sale) {
    return res.status(404).render("error", { title: "Venda não encontrada", message: "A venda indicada não existe." });
  }

  if (req.session.user.role !== "admin" && sale.user_id !== req.session.user.id) {
    return res.status(403).render("error", { title: "Acesso negado", message: "Não pode consultar esta venda." });
  }

  const [items] = await pool.execute("SELECT * FROM sale_items WHERE sale_id = ? ORDER BY id", [sale.id]);
  return res.render("pos/receipt", { title: "Recibo", sale, items });
}

app.get(
  "/pos/receipt/:id",
  requireAuth,
  asyncRoute(async (req, res) => renderSale(req, res, req.params.id)),
);

app.get(
  "/sales",
  requireAdmin,
  (req, res) => res.redirect("/sales/bar"),
);

async function renderSales(req, res, scope) {
  const normalizedScope = scope === "merchandising" ? "merchandising" : "bar";
  const filters = dateFilters(req.query);
  const [sales] = await pool.execute(
    `SELECT s.*, u.name AS user_name, pm.name AS payment_method, bt.name AS table_name
     FROM sales s
     INNER JOIN users u ON u.id = s.user_id
     INNER JOIN payment_methods pm ON pm.id = s.payment_method_id
     LEFT JOIN bar_tables bt ON bt.id = s.table_id
     WHERE EXISTS (
       SELECT 1
       FROM sale_items si
       INNER JOIN products p ON p.id = si.product_id
       WHERE si.sale_id = s.id AND p.product_type = ?
     ) ${filters.where}
     ORDER BY s.created_at DESC
     LIMIT 200`,
    [normalizedScope, ...filters.params],
  );

  res.render("sales/index", {
    title: normalizedScope === "merchandising" ? "Vendas Merchandising" : "Vendas Bar",
    sales,
    filters: req.query,
  });
}

app.get(
  "/sales/bar",
  requireAdmin,
  asyncRoute(async (req, res) => renderSales(req, res, "bar")),
);

app.get(
  "/sales/merchandising",
  requireAdmin,
  asyncRoute(async (req, res) => renderSales(req, res, "merchandising")),
);

app.get(
  "/my-sales",
  requireAuth,
  asyncRoute(async (req, res) => {
    const filters = dateFilters(req.query);
    const [sales] = await pool.execute(
      `SELECT s.*, u.name AS user_name, pm.name AS payment_method, bt.name AS table_name
       FROM sales s
       INNER JOIN users u ON u.id = s.user_id
       INNER JOIN payment_methods pm ON pm.id = s.payment_method_id
       LEFT JOIN bar_tables bt ON bt.id = s.table_id
       WHERE s.user_id = ? ${filters.where}
       ORDER BY s.created_at DESC
       LIMIT 200`,
      [req.session.user.id, ...filters.params],
    );

    res.render("sales/index", {
      title: "Minhas vendas",
      sales,
      filters: req.query,
    });
  }),
);

app.get(
  "/cash-summary",
  requireAuth,
  asyncRoute(async (req, res) => {
    const filters = dateFilters(req.query);
    const cashMethodId = await paymentMethods.getCashPaymentMethodId(1);

    const [barCash] = await pool.execute(
      `SELECT COUNT(DISTINCT s.id) AS sales_count, SUM(s.total_amount) AS total
       FROM sales s
       WHERE s.status = 'completed' AND s.payment_method_id = ? ${filters.where}
         AND EXISTS (
           SELECT 1
           FROM sale_items si
           INNER JOIN products p ON p.id = si.product_id
           WHERE si.sale_id = s.id AND p.product_type = 'bar'
         )`,
      [cashMethodId, ...filters.params],
    );

    const [barOtherPayments] = await pool.execute(
      `SELECT pm.name, pm.code, COUNT(DISTINCT s.id) AS sales_count, SUM(s.total_amount) AS total
       FROM sales s
       INNER JOIN payment_methods pm ON pm.id = s.payment_method_id
       WHERE s.status = 'completed' AND pm.active = 1 AND pm.code != 'cash' ${filters.where}
         AND EXISTS (
           SELECT 1
           FROM sale_items si
           INNER JOIN products p ON p.id = si.product_id
           WHERE si.sale_id = s.id AND p.product_type = 'bar'
         )
       GROUP BY pm.id, pm.name, pm.code
       ORDER BY total DESC`,
      filters.params,
    );

    const [merchCash] = await pool.execute(
      `SELECT COUNT(DISTINCT s.id) AS sales_count, SUM(s.total_amount) AS total
       FROM sales s
       WHERE s.status = 'completed' AND s.payment_method_id = ? ${filters.where}
         AND EXISTS (
           SELECT 1
           FROM sale_items si
           INNER JOIN products p ON p.id = si.product_id
           WHERE si.sale_id = s.id AND p.product_type = 'merchandising'
         )`,
      [cashMethodId, ...filters.params],
    );

    const [merchOtherPayments] = await pool.execute(
      `SELECT pm.name, pm.code, COUNT(DISTINCT s.id) AS sales_count, SUM(s.total_amount) AS total
       FROM sales s
       INNER JOIN payment_methods pm ON pm.id = s.payment_method_id
       WHERE s.status = 'completed' AND pm.active = 1 AND pm.code != 'cash' ${filters.where}
         AND EXISTS (
           SELECT 1
           FROM sale_items si
           INNER JOIN products p ON p.id = si.product_id
           WHERE si.sale_id = s.id AND p.product_type = 'merchandising'
         )
       GROUP BY pm.id, pm.name, pm.code
       ORDER BY total DESC`,
      filters.params,
    );

    res.render("cash-summary", {
      title: "Resumo de caixa",
      filters: req.query,
      barCash: barCash[0] || { sales_count: 0, total: 0 },
      merchCash: merchCash[0] || { sales_count: 0, total: 0 },
      barOtherPayments,
      merchOtherPayments,
    });
  }),
);

app.get(
  "/sales/:id",
  requireAuth,
  asyncRoute(async (req, res) => renderSale(req, res, req.params.id)),
);

app.post(
  "/sales/:id/cancel",
  requireAuth,
  asyncRoute(async (req, res) => {
    const saleId = parseInteger(req.params.id);
    const adminPin = String(req.body.admin_pin || "");
    const currentUser = req.session.user;

    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();

      const [[sale]] = await connection.execute(
        "SELECT id, receipt_number, status FROM sales WHERE id = ? FOR UPDATE",
        [saleId],
      );

      if (!sale) {
        throw new Error("Venda não encontrada.");
      }

      if (sale.status !== "completed") {
        throw new Error("A venda já não está em estado concluído.");
      }

      const adminUserId = await verifyAdminCancelPin(connection, adminPin);
      if (!adminUserId) {
        throw new Error("PIN de administrador inválido.");
      }

      const cancellingUserId = adminUserId;

      const [items] = await connection.execute(
        "SELECT id, product_id, quantity FROM sale_items WHERE sale_id = ? ORDER BY id",
        [saleId],
      );

      for (const item of items) {
        if (!item.product_id) {
          continue;
        }

        const [[product]] = await connection.execute(
          "SELECT id, stock FROM products WHERE id = ? AND deleted_at IS NULL FOR UPDATE",
          [item.product_id],
        );

        if (!product) {
          continue;
        }

        const quantityBefore = product.stock;
        const quantityAfter = quantityBefore + Number(item.quantity);

        await connection.execute("UPDATE products SET stock = ? WHERE id = ?", [quantityAfter, product.id]);
        await connection.execute(
          `INSERT INTO stock_movements
            (product_id, user_id, sale_item_id, type, quantity_change, quantity_before, quantity_after, reason)
           VALUES (?, ?, ?, 'manual_adjustment', ?, ?, ?, ?)`,
          [
            product.id,
            cancellingUserId,
            item.id,
            Number(item.quantity),
            quantityBefore,
            quantityAfter,
            `Cancelamento venda ${sale.receipt_number}`,
          ],
        );
      }

      await connection.execute("UPDATE sales SET status = 'cancelled' WHERE id = ?", [saleId]);
      await connection.commit();
      flash(req, "success", "Venda cancelada.");
    } catch (error) {
      await connection.rollback();
      flash(req, "error", error.message);
    } finally {
      connection.release();
    }

    const redirectTo = String(req.body.redirect_to || "").trim();
    return res.redirect(redirectTo || `/pos/receipt/${saleId}`);
  }),
);

app.get(
  "/users",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const [users] = await pool.execute("SELECT id, name, email, role, active, created_at FROM users ORDER BY name");
    res.render("users/index", { title: "Utilizadores", users });
  }),
);

app.get("/users/new", requireAdmin, (req, res) => {
  res.render("users/form", { title: "Novo utilizador", user: null, action: "/users" });
});

app.post(
  "/users",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const name = String(req.body.name || "").trim();
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const loginPin = String(req.body.login_pin || "").trim();
    const role = req.body.role === "admin" ? "admin" : "employee";
    const active = req.body.active ? 1 : 0;

    if (!name || !email || password.length < 6) {
      flash(req, "error", "Preencha nome, email e password com pelo menos 6 caracteres.");
      return res.redirect("/users/new");
    }

    if (loginPin && !/^\d{4,10}$/.test(loginPin)) {
      flash(req, "error", "O PIN de login deve ter entre 4 e 10 dígitos.");
      return res.redirect("/users/new");
    }

    if (loginPin && (await loginPinExists(pool, loginPin))) {
      flash(req, "error", "Esse PIN de login já está a ser usado por outro utilizador.");
      return res.redirect("/users/new");
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const loginPinHash = loginPin ? await bcrypt.hash(loginPin, 12) : null;
    await pool.execute("INSERT INTO users (name, email, password_hash, login_pin_hash, role, active) VALUES (?, ?, ?, ?, ?, ?)", [
      name,
      email,
      passwordHash,
      loginPinHash,
      role,
      active,
    ]);
    flash(req, "success", "Utilizador criado.");
    return res.redirect("/users");
  }),
);

app.get(
  "/users/:id/edit",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const [users] = await pool.execute("SELECT id, name, email, role, active FROM users WHERE id = ?", [req.params.id]);
    const user = users[0];

    if (!user) {
      return res.status(404).render("error", { title: "Utilizador não encontrado", message: "O utilizador indicado não existe." });
    }

    return res.render("users/form", { title: "Editar utilizador", user, action: `/users/${user.id}` });
  }),
);

app.post(
  "/users/:id",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const userId = parseInteger(req.params.id);
    const name = String(req.body.name || "").trim();
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const loginPin = String(req.body.login_pin || "").trim();
    const role = req.body.role === "admin" ? "admin" : "employee";
    const active = req.body.active ? 1 : 0;

    if (!name || !email) {
      flash(req, "error", "Preencha nome e email.");
      return res.redirect(`/users/${userId}/edit`);
    }

    if (loginPin && !/^\d{4,10}$/.test(loginPin)) {
      flash(req, "error", "O PIN de login deve ter entre 4 e 10 dígitos.");
      return res.redirect(`/users/${userId}/edit`);
    }

    if (loginPin && (await loginPinExists(pool, loginPin, userId))) {
      flash(req, "error", "Esse PIN de login já está a ser usado por outro utilizador.");
      return res.redirect(`/users/${userId}/edit`);
    }

    const loginPinHash = loginPin ? await bcrypt.hash(loginPin, 12) : null;

    if (password) {
      if (password.length < 6) {
        flash(req, "error", "A password deve ter pelo menos 6 caracteres.");
        return res.redirect(`/users/${userId}/edit`);
      }

      const passwordHash = await bcrypt.hash(password, 12);
      if (loginPinHash) {
        await pool.execute(
          "UPDATE users SET name = ?, email = ?, password_hash = ?, login_pin_hash = ?, role = ?, active = ? WHERE id = ?",
          [name, email, passwordHash, loginPinHash, role, active, userId],
        );
      } else {
        await pool.execute("UPDATE users SET name = ?, email = ?, password_hash = ?, role = ?, active = ? WHERE id = ?", [
          name,
          email,
          passwordHash,
          role,
          active,
          userId,
        ]);
      }
    } else {
      if (loginPinHash) {
        await pool.execute("UPDATE users SET name = ?, email = ?, login_pin_hash = ?, role = ?, active = ? WHERE id = ?", [
          name,
          email,
          loginPinHash,
          role,
          active,
          userId,
        ]);
      } else {
        await pool.execute("UPDATE users SET name = ?, email = ?, role = ?, active = ? WHERE id = ?", [
          name,
          email,
          role,
          active,
          userId,
        ]);
      }
    }

    if (req.session.user.id === userId) {
      req.session.user.name = name;
      req.session.user.email = email;
      req.session.user.role = role;
    }

    await defaultPasswords.refresh();
    flash(req, "success", "Utilizador atualizado.");
    return res.redirect("/users");
  }),
);

app.post(
  "/users/:id/delete",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const userId = parseInteger(req.params.id);

    if (userId === req.session.user.id) {
      flash(req, "error", "Não pode apagar o seu próprio utilizador.");
      return res.redirect("/users");
    }

    const [[usage]] = await pool.execute(
      `SELECT
        (SELECT COUNT(*) FROM sales WHERE user_id = ?) AS sales_count,
        (SELECT COUNT(*) FROM stock_movements WHERE user_id = ?) AS stock_count`,
      [userId, userId],
    );

    if (usage.sales_count > 0 || usage.stock_count > 0) {
      await pool.execute("UPDATE users SET active = 0 WHERE id = ?", [userId]);
      flash(req, "success", "Utilizador bloqueado para preservar o histórico.");
      return res.redirect("/users");
    }

    await pool.execute("DELETE FROM users WHERE id = ?", [userId]);
    await defaultPasswords.refresh();
    flash(req, "success", "Utilizador apagado.");
    return res.redirect("/users");
  }),
);

// Accepts "YYYY-MM-DD" (from <input type="date">). Returns { value } or { error }.
function parseBirthDate(raw) {
  const text = String(raw || "").trim();
  if (!text) {
    return { value: null };
  }
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return { error: "Indique uma data de nascimento válida." };
  }
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return { error: "Indique uma data de nascimento válida." };
  }
  if (year < 1900 || date.getTime() > Date.now()) {
    return { error: "A data de nascimento não pode ser no futuro nem anterior a 1900." };
  }
  return { value: text };
}

function toIsoDate(value) {
  if (!value) {
    return "";
  }
  if (value instanceof Date) {
    // The pool uses timezone "Z", so DATE columns arrive as UTC midnight.
    return value.toISOString().slice(0, 10);
  }
  return String(value).slice(0, 10);
}

function normalizeIdList(value) {
  if (value === undefined || value === null || value === "") {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

app.get(
  "/members",
  requireAuth,
  asyncRoute(async (req, res) => {
    const onlyActiveFilter = req.session.user.role === "admin" ? "" : "WHERE m.active = 1";
    const [members] = await pool.execute(
      `SELECT m.*,
         COALESCE(m.photo_file, (SELECT mi.file_name FROM member_images mi WHERE mi.member_id = m.id ORDER BY mi.id ASC LIMIT 1)) AS thumb_file,
         (SELECT COUNT(*) FROM member_images mi WHERE mi.member_id = m.id) AS image_count
       FROM members m ${onlyActiveFilter}
       ORDER BY m.name ASC`,
    );
    res.render("members/index", { title: "Sócios", members, toIsoDate });
  }),
);

app.get(
  "/members/new",
  requireAuth,
  asyncRoute(async (req, res) => {
    const emailSettings = await emailService.getSettings();
    res.render("members/form", {
      title: "Novo sócio",
      member: null,
      images: [],
      action: "/members",
      toIsoDate,
      maxImages: MAX_MEMBER_IMAGES,
      welcomeEnabled: emailSettings.welcome_enabled,
      emailConfigured: emailService.isConfigured(emailSettings),
    });
  }),
);

app.post(
  "/members",
  requireAuth,
  uploadMemberImages,
  asyncRoute(async (req, res) => {
    const memberNumber = String(req.body.member_number || "").trim();
    const name = String(req.body.name || "").trim();
    const email = String(req.body.email || "").trim() || null;
    const sendWelcome = Boolean(req.body.send_welcome);
    const birthDate = parseBirthDate(req.body.birth_date);
    const facebookConsent = req.body.facebook_consent ? 1 : 0;

    if (!memberNumber || !name) {
      discardUploadedFiles(req);
      flash(req, "error", "Número de sócio e nome são obrigatórios.");
      return res.redirect("/members/new");
    }

    if (birthDate.error) {
      discardUploadedFiles(req);
      flash(req, "error", birthDate.error);
      return res.redirect("/members/new");
    }

    if (email && (email.length > 190 || !isValidEmail(email))) {
      discardUploadedFiles(req);
      flash(req, "error", "Indique um email válido.");
      return res.redirect("/members/new");
    }

    const [existing] = await pool.execute("SELECT id FROM members WHERE member_number = ?", [memberNumber]);

    if (existing.length > 0) {
      discardUploadedFiles(req);
      flash(req, "error", "Já existe um sócio com este número.");
      return res.redirect("/members/new");
    }

    let memberId;
    try {
      const [result] = await pool.execute("INSERT INTO members (member_number, name, email, birth_date, facebook_consent, active) VALUES (?, ?, ?, ?, ?, 1)", [
        memberNumber,
        name,
        email,
        birthDate.value,
        facebookConsent,
      ]);
      memberId = result.insertId;
    } catch (error) {
      discardUploadedFiles(req);
      if (error && error.code === "ER_DUP_ENTRY") {
        flash(req, "error", "Já existe um sócio com este número.");
        return res.redirect("/members/new");
      }
      throw error;
    }

    await saveMemberPhoto(memberId, req);
    await saveMemberImages(memberId, uploadedFiles(req, "images"));

    let welcomeResult = null;
    if (email && sendWelcome) {
      welcomeResult = await trySendWelcome({ id: memberId, member_number: memberNumber, name, email });
    }

    flash(req, welcomeResult && welcomeResult.reason === "error" ? "error" : "success", `Sócio criado com sucesso.${welcomeEmailFlashSuffix(welcomeResult)}`);
    return res.redirect("/members");
  }),
);

app.get(
  "/members/:id/edit",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const memberId = parseInteger(req.params.id);
    const [members] = await pool.execute("SELECT * FROM members WHERE id = ?", [memberId]);
    const member = members[0];

    if (!member) {
      return res.status(404).render("error", { title: "Sócio não encontrado", message: "O sócio indicado não existe." });
    }

    const [images] = await pool.execute("SELECT * FROM member_images WHERE member_id = ? ORDER BY id ASC", [member.id]);
    const emailSettings = await emailService.getSettings();

    res.render("members/form", {
      title: "Editar sócio",
      member,
      images,
      action: `/members/${member.id}`,
      toIsoDate,
      maxImages: MAX_MEMBER_IMAGES,
      welcomeEnabled: emailSettings.welcome_enabled,
      emailConfigured: emailService.isConfigured(emailSettings),
    });
  }),
);

app.post(
  "/members/:id",
  requireAdmin,
  uploadMemberImages,
  asyncRoute(async (req, res) => {
    const memberId = parseInteger(req.params.id);
    const memberNumber = String(req.body.member_number || "").trim();
    const name = String(req.body.name || "").trim();
    const email = String(req.body.email || "").trim() || null;
    const active = req.body.active ? 1 : 0;
    const birthDate = parseBirthDate(req.body.birth_date);
    const facebookConsent = req.body.facebook_consent ? 1 : 0;

    if (!memberNumber || !name) {
      discardUploadedFiles(req);
      flash(req, "error", "Número de sócio e nome são obrigatórios.");
      return res.redirect(`/members/${memberId}/edit`);
    }

    if (birthDate.error) {
      discardUploadedFiles(req);
      flash(req, "error", birthDate.error);
      return res.redirect(`/members/${memberId}/edit`);
    }

    if (email && (email.length > 190 || !isValidEmail(email))) {
      discardUploadedFiles(req);
      flash(req, "error", "Indique um email válido.");
      return res.redirect(`/members/${memberId}/edit`);
    }

    const [existing] = await pool.execute("SELECT id FROM members WHERE member_number = ? AND id != ?", [memberNumber, memberId]);

    if (existing.length > 0) {
      discardUploadedFiles(req);
      flash(req, "error", "Já existe outro sócio com este número.");
      return res.redirect(`/members/${memberId}/edit`);
    }

    const [result] = await pool.execute("UPDATE members SET member_number = ?, name = ?, email = ?, birth_date = ?, facebook_consent = ?, active = ? WHERE id = ?", [
      memberNumber,
      name,
      email,
      birthDate.value,
      facebookConsent,
      active,
      memberId,
    ]);

    if (result.affectedRows === 0) {
      discardUploadedFiles(req);
      return res.status(404).render("error", { title: "Sócio não encontrado", message: "O sócio indicado não existe." });
    }

    await removeMemberImages(memberId, normalizeIdList(req.body.remove_images));
    await saveMemberPhoto(memberId, req, { remove: Boolean(req.body.remove_photo) });
    await saveMemberImages(memberId, uploadedFiles(req, "images"));

    flash(req, "success", "Sócio atualizado com sucesso.");
    return res.redirect("/members");
  }),
);

app.post(
  "/members/:id/welcome-email",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const memberId = parseInteger(req.params.id);
    const [[member]] = await pool.execute("SELECT * FROM members WHERE id = ?", [memberId]);

    if (!member) {
      return res.status(404).render("error", { title: "Sócio não encontrado", message: "O sócio indicado não existe." });
    }

    const result = await trySendWelcome(member, { force: true });
    if (result.sent) {
      flash(req, "success", `Email de boas-vindas enviado para ${member.email}.`);
    } else if (result.reason === "no-email") {
      flash(req, "error", "Este sócio não tem um email válido.");
    } else if (result.reason === "not-configured") {
      flash(req, "error", "Configure o servidor de email em Configuração > Email.");
    } else {
      flash(req, "error", `Não foi possível enviar o email (${result.message}).`);
    }
    return res.redirect(`/members/${memberId}/edit`);
  }),
);

app.post(
  "/members/:id/delete",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const memberId = parseInteger(req.params.id);
    await pool.execute("UPDATE members SET active = 0 WHERE id = ?", [memberId]);
    flash(req, "success", "Sócio inativado.");
    res.redirect("/members");
  }),
);

app.get(
  "/dues",
  requireAuth,
  asyncRoute(async (req, res) => {
    const year = parseInteger(req.query.year, currentYear());
    const expectedAmount = await duesAmountForYear(year);
    const q = String(req.query.q || "").trim();
    const params = [year, year, year, year];
    let memberFilter = "";

    if (q) {
      memberFilter = "AND (m.name LIKE ? OR m.member_number LIKE ?)";
      const needle = `%${q}%`;
      params.push(needle, needle);
    }

    const [members] = await pool.execute(
      `SELECT
         m.*,
         (SELECT COUNT(*) FROM member_dues_payments mdp WHERE mdp.member_id = m.id AND mdp.year = ? AND mdp.status = 'paid') AS paid_count,
         (SELECT COALESCE(SUM(mdp.amount), 0) FROM member_dues_payments mdp WHERE mdp.member_id = m.id AND mdp.year = ? AND mdp.status = 'paid') AS paid_total,
         (SELECT MAX(mdp.paid_at) FROM member_dues_payments mdp WHERE mdp.member_id = m.id AND mdp.year = ? AND mdp.status = 'paid') AS last_paid_at,
         r.status AS reminder_status, r.error_message AS reminder_error, r.updated_at AS reminder_at
       FROM members m
       LEFT JOIN dues_reminders r ON r.member_id = m.id AND r.year = ?
       WHERE m.active = 1 ${memberFilter}
       ORDER BY m.name ASC`,
      params,
    );

    let reminders = null;
    if (req.session.user.role === "admin" && year <= currentYear()) {
      const [emailSettings, pending] = await Promise.all([emailService.getSettings(), duesReminders.pending(year)]);
      reminders = {
        configured: emailService.isConfigured(emailSettings),
        count: pending.members.length,
        intervalDays: REMINDER_INTERVAL_DAYS,
      };
    }

    res.render("dues/index", {
      reminders,
      title: "Cotas",
      year,
      q,
      expectedAmount,
      members,
    });
  }),
);

// Must stay before "/dues/:memberId".
app.post(
  "/dues/reminders",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const year = parseInteger(req.body.year, currentYear());
    if (year > currentYear()) {
      flash(req, "error", "Só pode enviar avisos do ano atual ou de anos anteriores.");
      return res.redirect("/dues");
    }

    const result = await duesReminders.start(year);
    const errors = {
      running: "Já há avisos a ser enviados. Aguarde que terminem.",
      "not-configured": "Configure o servidor de email em Configuração > Email.",
      none: "Não há sócios para avisar.",
    };
    flash(
      req,
      result.started ? "success" : "error",
      result.started ? `A enviar ${result.count} aviso(s). Atualize a página para ver o resultado.` : errors[result.reason],
    );
    return res.redirect(`/dues?year=${year}`);
  }),
);

app.get(
  "/dues/:memberId",
  requireAuth,
  asyncRoute(async (req, res) => {
    const memberId = parseInteger(req.params.memberId);
    const year = parseInteger(req.query.year, currentYear());
    const expectedAmount = await duesAmountForYear(year);

    const [[member]] = await pool.execute("SELECT * FROM members WHERE id = ?", [memberId]);
    if (!member) {
      return res.status(404).render("error", { title: "Sócio não encontrado", message: "O sócio indicado não existe." });
    }

    const [payments] = await pool.execute(
      `SELECT mdp.*, pm.name AS payment_method_name, u.name AS user_name
       FROM member_dues_payments mdp
       INNER JOIN payment_methods pm ON pm.id = mdp.payment_method_id
       INNER JOIN users u ON u.id = mdp.user_id
       WHERE mdp.member_id = ? AND mdp.year = ?
       ORDER BY mdp.paid_at DESC, mdp.id DESC`,
      [memberId, year],
    );

    const [[totals]] = await pool.execute(
      `SELECT COALESCE(SUM(amount), 0) AS paid_total
       FROM member_dues_payments
       WHERE member_id = ? AND year = ? AND status = 'paid'`,
      [memberId, year],
    );
    const paidTotal = totals ? Number(totals.paid_total) : 0;
    const remainingAmount = Math.max(0, Number(expectedAmount || 0) - paidTotal);

    const activePaymentMethods = await paymentMethods.getActivePaymentMethods();

    res.render("dues/member", {
      title: "Pagamento de cotas",
      member,
      year,
      expectedAmount,
      paidTotal,
      remainingAmount,
      payments,
      paymentMethods: activePaymentMethods,
    });
  }),
);

app.post(
  "/dues/:memberId",
  requireAuth,
  asyncRoute(async (req, res) => {
    const memberId = parseInteger(req.params.memberId);
    const year = parseInteger(req.body.year, currentYear());
    const paymentMethodId = parseInteger(req.body.payment_method_id);
    const amount = parseNumber(req.body.amount, 0);
    const notes = String(req.body.notes || "").trim() || null;

    if (!memberId || !year || !paymentMethodId || amount <= 0) {
      flash(req, "error", "Indique ano, método de pagamento e valor.");
      return res.redirect(`/dues/${memberId}?year=${year}`);
    }

    const [[member]] = await pool.execute("SELECT id FROM members WHERE id = ? AND active = 1", [memberId]);
    if (!member) {
      return res.status(404).render("error", { title: "Sócio não encontrado", message: "O sócio indicado não existe ou está inativo." });
    }

    const [[paymentMethod]] = await pool.execute("SELECT id FROM payment_methods WHERE id = ? AND active = 1", [paymentMethodId]);
    if (!paymentMethod) {
      flash(req, "error", "Método de pagamento inválido.");
      return res.redirect(`/dues/${memberId}?year=${year}`);
    }

    await pool.execute(
      `INSERT INTO member_dues_payments (member_id, user_id, payment_method_id, year, amount, notes, status)
       VALUES (?, ?, ?, ?, ?, ?, 'paid')`,
      [memberId, req.session.user.id, paymentMethodId, year, amount, notes],
    );

    flash(req, "success", "Pagamento de cota registado.");
    return res.redirect(`/dues/${memberId}?year=${year}`);
  }),
);

app.post(
  "/dues/payments/:id/cancel",
  requireAuth,
  asyncRoute(async (req, res) => {
    const paymentId = parseInteger(req.params.id);
    const adminPin = String(req.body.admin_pin || "");
    const currentUser = req.session.user;
    const redirectTo = String(req.body.redirect_to || "").trim();

    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();
      const [[payment]] = await connection.execute(
        "SELECT id, member_id, year, status FROM member_dues_payments WHERE id = ? FOR UPDATE",
        [paymentId],
      );

      if (!payment) {
        throw new Error("Pagamento não encontrado.");
      }

      if (payment.status !== "paid") {
        throw new Error("Este pagamento já foi cancelado.");
      }

      const adminUserId = await verifyAdminCancelPin(connection, adminPin);
      if (!adminUserId) {
        throw new Error("PIN de administrador inválido.");
      }

      const cancellingUserId = adminUserId;

      await connection.execute(
        "UPDATE member_dues_payments SET status = 'cancelled', cancelled_at = NOW(), cancelled_by_user_id = ? WHERE id = ?",
        [cancellingUserId, paymentId],
      );

      await connection.commit();
      flash(req, "success", "Pagamento de cota cancelado.");
    } catch (error) {
      await connection.rollback();
      flash(req, "error", error.message);
    } finally {
      connection.release();
    }

    return res.redirect(redirectTo || "/dues");
  }),
);

app.get(
  "/reports",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const filters = normalizeReportFilters(req.query);
    const queryString = preserveReportQuery(filters);
    const itemFilters = reportItemFilters(filters);

    const [activePaymentMethods, users, categories] = await Promise.all([
      paymentMethods.getActivePaymentMethods(),
      pool.execute("SELECT id, name FROM users WHERE active = 1 ORDER BY name"),
      pool.execute("SELECT id, name, scope FROM categories WHERE active = 1 ORDER BY scope, name"),
    ]);
    const paymentMethodOptions = activePaymentMethods;
    const userOptions = users[0];
    const categoryOptions = categories[0];

    const [[summary]] = await pool.execute(
      `SELECT
         COUNT(DISTINCT s.id) AS sales_count,
         COALESCE(SUM(si.quantity), 0) AS items_sold,
         COALESCE(SUM(si.line_total), 0) AS total,
         COALESCE(SUM(CASE WHEN pm.code = 'cash' THEN si.line_total ELSE 0 END), 0) AS cash_total,
         COALESCE(SUM(CASE WHEN pm.code != 'cash' THEN si.line_total ELSE 0 END), 0) AS non_cash_total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       INNER JOIN payment_methods pm ON pm.id = s.payment_method_id
       INNER JOIN products p ON p.id = si.product_id
       ${itemFilters.where}`,
      itemFilters.params,
    );

    const [salesByDay] = await pool.execute(
      `SELECT DATE_FORMAT(s.created_at, '%Y-%m-%d') AS day,
              COUNT(DISTINCT s.id) AS sales_count,
              COALESCE(SUM(si.quantity), 0) AS quantity,
              COALESCE(SUM(si.line_total), 0) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       INNER JOIN products p ON p.id = si.product_id
       ${itemFilters.where}
       GROUP BY DATE_FORMAT(s.created_at, '%Y-%m-%d')
       ORDER BY day DESC
       LIMIT 60`,
      itemFilters.params,
    );

    const [salesByProduct] = await pool.execute(
      `SELECT p.name AS product_name, c.name AS category_name, p.product_type,
              COUNT(DISTINCT s.id) AS sales_count,
              COALESCE(SUM(si.quantity), 0) AS quantity,
              COALESCE(SUM(si.line_total), 0) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       INNER JOIN products p ON p.id = si.product_id
       INNER JOIN categories c ON c.id = p.category_id
       ${itemFilters.where}
       GROUP BY p.id, p.name, c.name, p.product_type
       ORDER BY total DESC, quantity DESC
       LIMIT 20`,
      itemFilters.params,
    );

    const [salesByEmployee] = await pool.execute(
      `SELECT u.name, COUNT(DISTINCT s.id) AS sales_count, COALESCE(SUM(si.line_total), 0) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       INNER JOIN users u ON u.id = s.user_id
       INNER JOIN products p ON p.id = si.product_id
       ${itemFilters.where}
       GROUP BY u.id, u.name
       ORDER BY total DESC
       LIMIT 20`,
      itemFilters.params,
    );

    const [paymentTotals] = await pool.execute(
      `SELECT pm.name, pm.code, COUNT(DISTINCT s.id) AS sales_count, COALESCE(SUM(si.line_total), 0) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       INNER JOIN payment_methods pm ON pm.id = s.payment_method_id
       INNER JOIN products p ON p.id = si.product_id
       ${itemFilters.where}
       GROUP BY pm.id, pm.name, pm.code
       ORDER BY total DESC`,
      itemFilters.params,
    );

    const [salesByCategory] = await pool.execute(
      `SELECT c.name, c.scope, COUNT(DISTINCT s.id) AS sales_count,
              COALESCE(SUM(si.quantity), 0) AS quantity,
              COALESCE(SUM(si.line_total), 0) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       INNER JOIN products p ON p.id = si.product_id
       INNER JOIN categories c ON c.id = p.category_id
       ${itemFilters.where}
       GROUP BY c.id, c.name, c.scope
       ORDER BY total DESC`,
      itemFilters.params,
    );

    const lowStockClauses = ["p.deleted_at IS NULL", "p.active = 1", "p.stock <= p.low_stock_threshold"];
    const lowStockParams = [];
    if (filters.area !== "all") {
      lowStockClauses.push("p.product_type = ?");
      lowStockParams.push(filters.area);
    }
    if (filters.categoryId) {
      lowStockClauses.push("p.category_id = ?");
      lowStockParams.push(filters.categoryId);
    }
    const [lowStock] = await pool.execute(
      `SELECT p.*, c.name AS category_name
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       WHERE ${lowStockClauses.join(" AND ")}
       ORDER BY p.stock ASC, p.name ASC
       LIMIT 50`,
      lowStockParams,
    );

    const total = Number(summary.total || 0);
    const salesCount = Number(summary.sales_count || 0);

    return res.render("reports/workbench", {
      title: "Analytics",
      filters,
      queryString,
      paymentMethodOptions,
      userOptions,
      categoryOptions,
      exportLink: (type) => reportExportLink(type, queryString),
      summary: {
        ...summary,
        average_sale: salesCount > 0 ? total / salesCount : 0,
      },
      salesByDay: decorateReportRows(salesByDay.slice().reverse(), "total"),
      salesByProduct: decorateReportRows(salesByProduct, "total"),
      salesByEmployee: decorateReportRows(salesByEmployee, "total"),
      paymentTotals: decorateReportRows(paymentTotals, "total"),
      salesByCategory: decorateReportRows(salesByCategory, "total"),
      lowStock: decorateReportRows(lowStock, "low_stock_threshold"),
    });
  }),
);

app.get(
  "/reports/export/:type",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const filters = normalizeReportFilters(req.query);
    const itemFilters = reportItemFilters(filters);
    const type = String(req.params.type || "");
    const exports = {
      daily: {
        filename: "relatorio-vendas-dia.csv",
        columns: [
          { key: "day", label: "Dia" },
          { key: "sales_count", label: "Vendas" },
          { key: "quantity", label: "Artigos" },
          { key: "total", label: "Total" },
        ],
        sql: `SELECT DATE_FORMAT(s.created_at, '%Y-%m-%d') AS day,
                     COUNT(DISTINCT s.id) AS sales_count,
                     COALESCE(SUM(si.quantity), 0) AS quantity,
                     COALESCE(SUM(si.line_total), 0) AS total
              FROM sale_items si
              INNER JOIN sales s ON s.id = si.sale_id
              INNER JOIN products p ON p.id = si.product_id
              ${itemFilters.where}
              GROUP BY DATE_FORMAT(s.created_at, '%Y-%m-%d')
              ORDER BY day DESC`,
      },
      products: {
        filename: "relatorio-produtos.csv",
        columns: [
          { key: "product_name", label: "Produto" },
          { key: "category_name", label: "Categoria" },
          { key: "product_type", label: "Area" },
          { key: "sales_count", label: "Vendas" },
          { key: "quantity", label: "Quantidade" },
          { key: "total", label: "Total" },
        ],
        sql: `SELECT p.name AS product_name, c.name AS category_name, p.product_type,
                     COUNT(DISTINCT s.id) AS sales_count,
                     COALESCE(SUM(si.quantity), 0) AS quantity,
                     COALESCE(SUM(si.line_total), 0) AS total
              FROM sale_items si
              INNER JOIN sales s ON s.id = si.sale_id
              INNER JOIN products p ON p.id = si.product_id
              INNER JOIN categories c ON c.id = p.category_id
              ${itemFilters.where}
              GROUP BY p.id, p.name, c.name, p.product_type
              ORDER BY total DESC, quantity DESC`,
      },
      payments: {
        filename: "relatorio-pagamentos.csv",
        columns: [
          { key: "name", label: "Metodo" },
          { key: "code", label: "Codigo" },
          { key: "sales_count", label: "Vendas" },
          { key: "total", label: "Total" },
        ],
        sql: `SELECT pm.name, pm.code,
                     COUNT(DISTINCT s.id) AS sales_count,
                     COALESCE(SUM(si.line_total), 0) AS total
              FROM sale_items si
              INNER JOIN sales s ON s.id = si.sale_id
              INNER JOIN payment_methods pm ON pm.id = s.payment_method_id
              INNER JOIN products p ON p.id = si.product_id
              ${itemFilters.where}
              GROUP BY pm.id, pm.name, pm.code
              ORDER BY total DESC`,
      },
      employees: {
        filename: "relatorio-funcionarios.csv",
        columns: [
          { key: "name", label: "Funcionario" },
          { key: "sales_count", label: "Vendas" },
          { key: "total", label: "Total" },
        ],
        sql: `SELECT u.name,
                     COUNT(DISTINCT s.id) AS sales_count,
                     COALESCE(SUM(si.line_total), 0) AS total
              FROM sale_items si
              INNER JOIN sales s ON s.id = si.sale_id
              INNER JOIN users u ON u.id = s.user_id
              INNER JOIN products p ON p.id = si.product_id
              ${itemFilters.where}
              GROUP BY u.id, u.name
              ORDER BY total DESC`,
      },
      categories: {
        filename: "relatorio-categorias.csv",
        columns: [
          { key: "name", label: "Categoria" },
          { key: "scope", label: "Area" },
          { key: "sales_count", label: "Vendas" },
          { key: "quantity", label: "Quantidade" },
          { key: "total", label: "Total" },
        ],
        sql: `SELECT c.name, c.scope,
                     COUNT(DISTINCT s.id) AS sales_count,
                     COALESCE(SUM(si.quantity), 0) AS quantity,
                     COALESCE(SUM(si.line_total), 0) AS total
              FROM sale_items si
              INNER JOIN sales s ON s.id = si.sale_id
              INNER JOIN products p ON p.id = si.product_id
              INNER JOIN categories c ON c.id = p.category_id
              ${itemFilters.where}
              GROUP BY c.id, c.name, c.scope
              ORDER BY total DESC`,
      },
    };

    const definition = exports[type];
    if (!definition) {
      return res.redirect("/reports");
    }

    const [rows] = await pool.execute(definition.sql, itemFilters.params);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${definition.filename}"`);
    return res.send(rowsToCsv(definition.columns, rows));
  }),
);

app.get(
  "/reports/general",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const filters = dateFilters(req.query);
    const [salesByDay] = await pool.execute(
      `SELECT DATE_FORMAT(s.created_at, '%Y-%m-%d') AS day, COUNT(*) AS sales_count, SUM(s.total_amount) AS total
       FROM sales s
       WHERE s.status = 'completed' ${filters.where}
       GROUP BY DATE_FORMAT(s.created_at, '%Y-%m-%d')
       ORDER BY day DESC`,
      filters.params,
    );
    const [salesByProduct] = await pool.execute(
      `SELECT si.product_name, SUM(si.quantity) AS quantity, SUM(si.line_total) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       WHERE s.status = 'completed' ${filters.where}
       GROUP BY si.product_name
       ORDER BY quantity DESC`,
      filters.params,
    );
    const [salesByEmployee] = await pool.execute(
      `SELECT u.name, COUNT(s.id) AS sales_count, SUM(s.total_amount) AS total
       FROM sales s
       INNER JOIN users u ON u.id = s.user_id
       WHERE s.status = 'completed' ${filters.where}
       GROUP BY u.id, u.name
       ORDER BY total DESC`,
      filters.params,
    );
    const [paymentTotals] = await pool.execute(
      `SELECT pm.name, COUNT(s.id) AS sales_count, SUM(s.total_amount) AS total
       FROM sales s
       INNER JOIN payment_methods pm ON pm.id = s.payment_method_id
       WHERE s.status = 'completed' ${filters.where}
       GROUP BY pm.id, pm.name
       ORDER BY total DESC`,
      filters.params,
    );
    const [lowStock] = await pool.execute(
      `SELECT p.*, c.name AS category_name
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       WHERE p.deleted_at IS NULL AND p.active = 1 AND p.stock <= p.low_stock_threshold
       ORDER BY p.stock ASC, p.name ASC`,
    );

    res.render("reports/index", {
      title: "Relatórios Gerais",
      filters: req.query,
      salesByDay,
      salesByProduct,
      salesByEmployee,
      paymentTotals,
      lowStock,
    });
  }),
);

app.get(
  "/reports/merchandising",
  requireAuth,
  asyncRoute(async (req, res) => {
    const filters = normalizeMerchReportFilters(req.query);
    const queryString = preserveMerchReportQuery(filters);
    const reportFilters = merchReportFilters(filters);
    const categories = await getActiveCategories("merchandising");
    const [paymentMethodOptions, userRows] = await Promise.all([
      paymentMethods.getActivePaymentMethods(),
      pool.execute("SELECT id, name FROM users WHERE active = 1 ORDER BY name"),
    ]);
    const userOptions = userRows[0];

    const [[summary]] = await pool.execute(
      `SELECT COUNT(DISTINCT s.id) AS sales_count,
              COALESCE(SUM(si.quantity), 0) AS items_sold,
              COALESCE(SUM(si.line_total), 0) AS total,
              COUNT(DISTINCT NULLIF(CONCAT(COALESCE(s.member_number, ''), '|', COALESCE(s.member_name, '')), '|')) AS buyers_count
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       INNER JOIN products p ON p.id = si.product_id
       ${reportFilters.where}`,
      reportFilters.params,
    );

    const [merchByMember] = await pool.execute(
      `SELECT s.member_number, s.member_name,
              COUNT(DISTINCT s.id) AS sales_count,
              COALESCE(SUM(si.quantity), 0) AS quantity,
              COALESCE(SUM(si.line_total), 0) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       INNER JOIN products p ON p.id = si.product_id
       ${reportFilters.where}
       GROUP BY s.member_number, s.member_name
       ORDER BY total DESC
       LIMIT 50`,
      reportFilters.params,
    );

    const [merchByProduct] = await pool.execute(
      `SELECT p.id AS product_id, si.product_name, c.name AS category_name,
              COUNT(DISTINCT s.id) AS sales_count,
              COALESCE(SUM(si.quantity), 0) AS quantity,
              COALESCE(SUM(si.line_total), 0) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       INNER JOIN products p ON p.id = si.product_id
       INNER JOIN categories c ON c.id = p.category_id
       ${reportFilters.where}
       GROUP BY p.id, si.product_name, c.name
       ORDER BY total DESC, quantity DESC
       LIMIT 50`,
      reportFilters.params,
    );

    const [merchByMemberProduct] = await pool.execute(
      `SELECT
         s.member_number,
         s.member_name,
         si.product_name,
         COUNT(DISTINCT s.id) AS sales_count,
         COALESCE(SUM(si.quantity), 0) AS quantity,
         COALESCE(SUM(si.line_total), 0) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       INNER JOIN products p ON p.id = si.product_id
       ${reportFilters.where}
       GROUP BY s.member_number, s.member_name, si.product_name
       ORDER BY total DESC, quantity DESC
       LIMIT 200`,
      reportFilters.params,
    );

    const [salesByDay] = await pool.execute(
      `SELECT DATE_FORMAT(s.created_at, '%Y-%m-%d') AS day,
              COUNT(DISTINCT s.id) AS sales_count,
              COALESCE(SUM(si.quantity), 0) AS quantity,
              COALESCE(SUM(si.line_total), 0) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       INNER JOIN products p ON p.id = si.product_id
       ${reportFilters.where}
       GROUP BY DATE_FORMAT(s.created_at, '%Y-%m-%d')
       ORDER BY day ASC
       LIMIT 90`,
      reportFilters.params,
    );

    const [salesByCategory] = await pool.execute(
      `SELECT c.name, COUNT(DISTINCT s.id) AS sales_count,
              COALESCE(SUM(si.quantity), 0) AS quantity,
              COALESCE(SUM(si.line_total), 0) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       INNER JOIN products p ON p.id = si.product_id
       INNER JOIN categories c ON c.id = p.category_id
       ${reportFilters.where}
       GROUP BY c.id, c.name
       ORDER BY total DESC`,
      reportFilters.params,
    );

    const [paymentTotals] = await pool.execute(
      `SELECT pm.name, pm.code, COUNT(DISTINCT s.id) AS sales_count, COALESCE(SUM(si.line_total), 0) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       INNER JOIN payment_methods pm ON pm.id = s.payment_method_id
       INNER JOIN products p ON p.id = si.product_id
       ${reportFilters.where}
       GROUP BY pm.id, pm.name, pm.code
       ORDER BY total DESC`,
      reportFilters.params,
    );

    const [recentSales] = await pool.execute(
      `SELECT s.id, s.receipt_number, s.member_number, s.member_name, s.created_at,
              u.name AS user_name, pm.name AS payment_method_name,
              COALESCE(SUM(si.quantity), 0) AS quantity,
              COALESCE(SUM(si.line_total), 0) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       INNER JOIN products p ON p.id = si.product_id
       INNER JOIN users u ON u.id = s.user_id
       INNER JOIN payment_methods pm ON pm.id = s.payment_method_id
       ${reportFilters.where}
       GROUP BY s.id, s.receipt_number, s.member_number, s.member_name, s.created_at, u.name, pm.name
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT 50`,
      reportFilters.params,
    );

    const [lowStock] = await pool.execute(
      `SELECT p.*, c.name AS category_name
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       WHERE p.deleted_at IS NULL AND p.active = 1 AND p.product_type = 'merchandising' AND p.stock <= p.low_stock_threshold
       ORDER BY p.stock ASC, p.name ASC
       LIMIT 25`,
    );

    const topProduct = merchByProduct[0] || null;
    const salesCount = Number(summary.sales_count || 0);
    const total = Number(summary.total || 0);

    res.render("reports/merchandising", {
      title: "Relatório Merchandising",
      filters,
      queryString,
      categories,
      paymentMethodOptions,
      userOptions,
      exportLink: (type) => merchExportLink(type, queryString),
      summary: {
        ...summary,
        average_sale: salesCount > 0 ? total / salesCount : 0,
        top_product: topProduct ? topProduct.product_name : "",
      },
      merchByMember: decorateReportRows(merchByMember, "total"),
      merchByProduct: decorateReportRows(merchByProduct, "total"),
      merchByMemberProduct,
      salesByDay: decorateReportRows(salesByDay, "total"),
      salesByCategory: decorateReportRows(salesByCategory, "total"),
      paymentTotals: decorateReportRows(paymentTotals, "total"),
      recentSales,
      lowStock,
    });
  }),
);

app.get(
  "/reports/merchandising/export/:type",
  requireAuth,
  asyncRoute(async (req, res) => {
    const filters = normalizeMerchReportFilters(req.query);
    const reportFilters = merchReportFilters(filters);
    const type = String(req.params.type || "");
    const exports = {
      products: {
        filename: "merchandising-produtos.csv",
        columns: [
          { key: "product_name", label: "Produto" },
          { key: "category_name", label: "Categoria" },
          { key: "sales_count", label: "Vendas" },
          { key: "quantity", label: "Quantidade" },
          { key: "total", label: "Total" },
        ],
        sql: `SELECT si.product_name, c.name AS category_name,
                     COUNT(DISTINCT s.id) AS sales_count,
                     COALESCE(SUM(si.quantity), 0) AS quantity,
                     COALESCE(SUM(si.line_total), 0) AS total
              FROM sale_items si
              INNER JOIN sales s ON s.id = si.sale_id
              INNER JOIN products p ON p.id = si.product_id
              INNER JOIN categories c ON c.id = p.category_id
              ${reportFilters.where}
              GROUP BY p.id, si.product_name, c.name
              ORDER BY total DESC`,
      },
      members: {
        filename: "merchandising-socios.csv",
        columns: [
          { key: "member_number", label: "Numero" },
          { key: "member_name", label: "Socio" },
          { key: "sales_count", label: "Vendas" },
          { key: "quantity", label: "Quantidade" },
          { key: "total", label: "Total" },
        ],
        sql: `SELECT s.member_number, s.member_name,
                     COUNT(DISTINCT s.id) AS sales_count,
                     COALESCE(SUM(si.quantity), 0) AS quantity,
                     COALESCE(SUM(si.line_total), 0) AS total
              FROM sale_items si
              INNER JOIN sales s ON s.id = si.sale_id
              INNER JOIN products p ON p.id = si.product_id
              ${reportFilters.where}
              GROUP BY s.member_number, s.member_name
              ORDER BY total DESC`,
      },
      matrix: {
        filename: "merchandising-quem-comprou-o-que.csv",
        columns: [
          { key: "member_number", label: "Numero" },
          { key: "member_name", label: "Socio" },
          { key: "product_name", label: "Produto" },
          { key: "sales_count", label: "Vendas" },
          { key: "quantity", label: "Quantidade" },
          { key: "total", label: "Total" },
        ],
        sql: `SELECT s.member_number, s.member_name, si.product_name,
                     COUNT(DISTINCT s.id) AS sales_count,
                     COALESCE(SUM(si.quantity), 0) AS quantity,
                     COALESCE(SUM(si.line_total), 0) AS total
              FROM sale_items si
              INNER JOIN sales s ON s.id = si.sale_id
              INNER JOIN products p ON p.id = si.product_id
              ${reportFilters.where}
              GROUP BY s.member_number, s.member_name, si.product_name
              ORDER BY total DESC, quantity DESC`,
      },
      daily: {
        filename: "merchandising-diario.csv",
        columns: [
          { key: "day", label: "Dia" },
          { key: "sales_count", label: "Vendas" },
          { key: "quantity", label: "Quantidade" },
          { key: "total", label: "Total" },
        ],
        sql: `SELECT DATE_FORMAT(s.created_at, '%Y-%m-%d') AS day,
                     COUNT(DISTINCT s.id) AS sales_count,
                     COALESCE(SUM(si.quantity), 0) AS quantity,
                     COALESCE(SUM(si.line_total), 0) AS total
              FROM sale_items si
              INNER JOIN sales s ON s.id = si.sale_id
              INNER JOIN products p ON p.id = si.product_id
              ${reportFilters.where}
              GROUP BY DATE_FORMAT(s.created_at, '%Y-%m-%d')
              ORDER BY day DESC`,
      },
      recent: {
        filename: "merchandising-vendas-recentes.csv",
        columns: [
          { key: "receipt_number", label: "Recibo" },
          { key: "created_at", label: "Data" },
          { key: "member_number", label: "Numero" },
          { key: "member_name", label: "Socio" },
          { key: "quantity", label: "Quantidade" },
          { key: "total", label: "Total" },
          { key: "payment_method_name", label: "Pagamento" },
          { key: "user_name", label: "Utilizador" },
        ],
        sql: `SELECT s.receipt_number, s.created_at, s.member_number, s.member_name,
                     COALESCE(SUM(si.quantity), 0) AS quantity,
                     COALESCE(SUM(si.line_total), 0) AS total,
                     pm.name AS payment_method_name,
                     u.name AS user_name
              FROM sale_items si
              INNER JOIN sales s ON s.id = si.sale_id
              INNER JOIN products p ON p.id = si.product_id
              INNER JOIN payment_methods pm ON pm.id = s.payment_method_id
              INNER JOIN users u ON u.id = s.user_id
              ${reportFilters.where}
              GROUP BY s.id, s.receipt_number, s.created_at, s.member_number, s.member_name, pm.name, u.name
              ORDER BY s.created_at DESC`,
      },
      categories: {
        filename: "merchandising-categorias.csv",
        columns: [
          { key: "name", label: "Categoria" },
          { key: "sales_count", label: "Vendas" },
          { key: "quantity", label: "Quantidade" },
          { key: "total", label: "Total" },
        ],
        sql: `SELECT c.name, COUNT(DISTINCT s.id) AS sales_count,
                     COALESCE(SUM(si.quantity), 0) AS quantity,
                     COALESCE(SUM(si.line_total), 0) AS total
              FROM sale_items si
              INNER JOIN sales s ON s.id = si.sale_id
              INNER JOIN products p ON p.id = si.product_id
              INNER JOIN categories c ON c.id = p.category_id
              ${reportFilters.where}
              GROUP BY c.id, c.name
              ORDER BY total DESC`,
      },
      payments: {
        filename: "merchandising-pagamentos.csv",
        columns: [
          { key: "name", label: "Metodo" },
          { key: "sales_count", label: "Vendas" },
          { key: "total", label: "Total" },
        ],
        sql: `SELECT pm.name, COUNT(DISTINCT s.id) AS sales_count, COALESCE(SUM(si.line_total), 0) AS total
              FROM sale_items si
              INNER JOIN sales s ON s.id = si.sale_id
              INNER JOIN payment_methods pm ON pm.id = s.payment_method_id
              INNER JOIN products p ON p.id = si.product_id
              ${reportFilters.where}
              GROUP BY pm.id, pm.name
              ORDER BY total DESC`,
      },
    };

    const definition = exports[type];
    if (!definition) {
      return res.redirect("/reports/merchandising");
    }

    const [rows] = await pool.execute(definition.sql, reportFilters.params);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${definition.filename}"`);
    return res.send(rowsToCsv(definition.columns, rows));
  }),
);

app.get(
  "/api/members",
  requireAuth,
  asyncRoute(async (req, res) => {
    const query = String(req.query.q || "").trim();
    const params = [];
    let where = "WHERE active = 1";

    if (query) {
      where += " AND (member_number LIKE ? OR name LIKE ?)";
      const needle = `%${query}%`;
      params.push(needle, needle);
    }

    const [members] = await pool.execute(
      `SELECT member_number, name
       FROM members
       ${where}
       ORDER BY name ASC
       LIMIT 200`,
      params,
    );

    res.json({ ok: true, members });
  }),
);

app.get(
  "/reports/dues",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const filters = normalizeDuesReportFilters(req.query, currentYear());
    const queryString = preserveDuesReportQuery(filters);
    const year = filters.year;
    const expectedAmount = await duesAmountForYear(year);
    const paymentFilter = duesPaymentFilters(filters);
    const searchFilter = memberSearchFilter(filters);
    const paymentMethodOptions = await paymentMethods.getActivePaymentMethods();

    const [[activeMembers]] = await pool.execute(
      `SELECT COUNT(*) AS count
       FROM members m
       WHERE m.active = 1 ${searchFilter.where}`,
      searchFilter.params,
    );
    const expectedTotal = Number(activeMembers ? activeMembers.count : 0) * Number(expectedAmount || 0);

    const [duesTotal] = await pool.execute(
      `SELECT COUNT(*) AS payments_count, SUM(mdp.amount) AS total
       FROM member_dues_payments mdp
       INNER JOIN members m ON m.id = mdp.member_id
       WHERE ${paymentFilter.where} ${searchFilter.where}`,
      [...paymentFilter.params, ...searchFilter.params],
    );
    const paidTotal = Number((duesTotal[0] && duesTotal[0].total) || 0);
    const outstandingTotal = Math.max(0, Number(expectedTotal) - paidTotal);
    const collectionRate = makePercent(paidTotal, expectedTotal);

    const [duesByMethod] = await pool.execute(
      `SELECT pm.name, COUNT(*) AS payments_count, SUM(mdp.amount) AS total
       FROM member_dues_payments mdp
       INNER JOIN payment_methods pm ON pm.id = mdp.payment_method_id
       INNER JOIN members m ON m.id = mdp.member_id
       WHERE ${paymentFilter.where} ${searchFilter.where}
       GROUP BY pm.id, pm.name
       ORDER BY total DESC`,
      [...paymentFilter.params, ...searchFilter.params],
    );

    const [duesByMember] = await pool.execute(
      `SELECT m.member_number, m.name, COUNT(*) AS payments_count, SUM(mdp.amount) AS total, MAX(mdp.paid_at) AS last_paid_at
       FROM member_dues_payments mdp
       INNER JOIN members m ON m.id = mdp.member_id
       WHERE ${paymentFilter.where} ${searchFilter.where}
       GROUP BY m.id, m.member_number, m.name
       HAVING SUM(mdp.amount) >= ?
       ORDER BY total DESC, m.name ASC
       LIMIT 200`,
      [...paymentFilter.params, ...searchFilter.params, expectedAmount],
    );

    const balanceHaving = filters.status === "partial"
      ? "COALESCE(SUM(mdp.amount), 0) > 0 AND COALESCE(SUM(mdp.amount), 0) < ?"
      : "COALESCE(SUM(mdp.amount), 0) < ?";
    const [unpaidMembers] = await pool.execute(
      `SELECT m.member_number, m.name
       FROM members m
       WHERE m.active = 1 ${searchFilter.where}
         AND NOT EXISTS (
           SELECT 1 FROM member_dues_payments mdp
           WHERE mdp.member_id = m.id AND ${paymentFilter.where}
         )
       ORDER BY m.name ASC
       LIMIT 200`,
      [...searchFilter.params, ...paymentFilter.params],
    );

    const [membersWithBalance] = await pool.execute(
      `SELECT
         m.member_number, m.name, COALESCE(SUM(mdp.amount), 0) AS paid_total, MAX(mdp.paid_at) AS last_paid_at
       FROM members m
       LEFT JOIN member_dues_payments mdp
         ON mdp.member_id = m.id AND ${paymentFilter.where}
       WHERE m.active = 1 ${searchFilter.where}
       GROUP BY m.id, m.member_number, m.name
       HAVING ${balanceHaving}
       ORDER BY ( ? - COALESCE(SUM(mdp.amount), 0) ) DESC, m.name ASC
       LIMIT 200`,
      [...paymentFilter.params, ...searchFilter.params, expectedAmount, expectedAmount],
    );

    const [memberStatusCountsRows] = await pool.execute(
      `SELECT
         SUM(CASE WHEN paid_total >= ? THEN 1 ELSE 0 END) AS paid_members,
         SUM(CASE WHEN paid_total > 0 AND paid_total < ? THEN 1 ELSE 0 END) AS partial_members,
         SUM(CASE WHEN paid_total = 0 THEN 1 ELSE 0 END) AS unpaid_members
       FROM (
         SELECT m.id, COALESCE(SUM(mdp.amount), 0) AS paid_total
         FROM members m
         LEFT JOIN member_dues_payments mdp
           ON mdp.member_id = m.id AND ${paymentFilter.where}
         WHERE m.active = 1 ${searchFilter.where}
         GROUP BY m.id
       ) member_totals`,
      [expectedAmount, expectedAmount, ...paymentFilter.params, ...searchFilter.params],
    );
    const memberStatusCounts = memberStatusCountsRows[0] || { paid_members: 0, partial_members: 0, unpaid_members: 0 };

    const [monthlyTrend] = await pool.execute(
      `SELECT DATE_FORMAT(mdp.paid_at, '%Y-%m') AS month, COUNT(*) AS payments_count, SUM(mdp.amount) AS total
       FROM member_dues_payments mdp
       INNER JOIN members m ON m.id = mdp.member_id
       WHERE ${paymentFilter.where} ${searchFilter.where}
       GROUP BY DATE_FORMAT(mdp.paid_at, '%Y-%m')
       ORDER BY month ASC`,
      [...paymentFilter.params, ...searchFilter.params],
    );

    const [recentPayments] = await pool.execute(
      `SELECT mdp.amount, mdp.paid_at, pm.name AS payment_method_name, u.name AS user_name, m.member_number, m.name
       FROM member_dues_payments mdp
       INNER JOIN members m ON m.id = mdp.member_id
       INNER JOIN payment_methods pm ON pm.id = mdp.payment_method_id
       INNER JOIN users u ON u.id = mdp.user_id
       WHERE ${paymentFilter.where} ${searchFilter.where}
       ORDER BY mdp.paid_at DESC, mdp.id DESC
       LIMIT 50`,
      [...paymentFilter.params, ...searchFilter.params],
    );

    const maxOutstanding = Math.max(
      0,
      ...membersWithBalance.map((row) => Math.max(0, Number(expectedAmount || 0) - Number(row.paid_total || 0))),
    );
    const decoratedMembersWithBalance = membersWithBalance.map((row) => {
      const outstanding = Math.max(0, Number(expectedAmount || 0) - Number(row.paid_total || 0));
      return {
        ...row,
        outstanding,
        percent: makePercent(outstanding, maxOutstanding),
      };
    });

    res.render("reports/dues", {
      title: "Relatório de Cotas",
      filters,
      queryString,
      year,
      expectedAmount,
      expectedTotal,
      outstandingTotal,
      paidTotal,
      collectionRate,
      paymentMethodOptions,
      exportLink: (type) => duesExportLink(type, queryString),
      duesTotal: duesTotal[0] || { payments_count: 0, total: 0 },
      duesByMethod: decorateReportRows(duesByMethod, "total"),
      duesByMember,
      unpaidMembers,
      membersWithBalance: decoratedMembersWithBalance,
      memberStatusCounts,
      monthlyTrend: decorateReportRows(monthlyTrend, "total"),
      recentPayments,
    });
  }),
);

app.get(
  "/reports/dues/export/:type",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const filters = normalizeDuesReportFilters(req.query, currentYear());
    const paymentFilter = duesPaymentFilters(filters);
    const searchFilter = memberSearchFilter(filters);
    const expectedAmount = await duesAmountForYear(filters.year);
    const type = String(req.params.type || "");
    const exports = {
      paid: {
        filename: "cotas-socios-pagos.csv",
        columns: [
          { key: "member_number", label: "Numero" },
          { key: "name", label: "Socio" },
          { key: "payments_count", label: "Pagamentos" },
          { key: "total", label: "Total" },
          { key: "last_paid_at", label: "Ultimo pagamento" },
        ],
        sql: `SELECT m.member_number, m.name, COUNT(*) AS payments_count, SUM(mdp.amount) AS total, MAX(mdp.paid_at) AS last_paid_at
              FROM member_dues_payments mdp
              INNER JOIN members m ON m.id = mdp.member_id
              WHERE ${paymentFilter.where} ${searchFilter.where}
              GROUP BY m.id, m.member_number, m.name
              HAVING SUM(mdp.amount) >= ?
              ORDER BY total DESC, m.name ASC`,
        params: [...paymentFilter.params, ...searchFilter.params, expectedAmount],
      },
      outstanding: {
        filename: "cotas-saldos-em-falta.csv",
        columns: [
          { key: "member_number", label: "Numero" },
          { key: "name", label: "Socio" },
          { key: "paid_total", label: "Pago" },
          { key: "outstanding", label: "Em falta" },
          { key: "last_paid_at", label: "Ultimo pagamento" },
        ],
        sql: `SELECT m.member_number, m.name,
                     COALESCE(SUM(mdp.amount), 0) AS paid_total,
                     (? - COALESCE(SUM(mdp.amount), 0)) AS outstanding,
                     MAX(mdp.paid_at) AS last_paid_at
              FROM members m
              LEFT JOIN member_dues_payments mdp
                ON mdp.member_id = m.id AND ${paymentFilter.where}
              WHERE m.active = 1 ${searchFilter.where}
              GROUP BY m.id, m.member_number, m.name
              HAVING COALESCE(SUM(mdp.amount), 0) < ?
              ORDER BY outstanding DESC, m.name ASC`,
        params: [expectedAmount, ...paymentFilter.params, ...searchFilter.params, expectedAmount],
      },
      unpaid: {
        filename: "cotas-socios-sem-pagamento.csv",
        columns: [
          { key: "member_number", label: "Numero" },
          { key: "name", label: "Socio" },
        ],
        sql: `SELECT m.member_number, m.name
              FROM members m
              WHERE m.active = 1 ${searchFilter.where}
                AND NOT EXISTS (
                  SELECT 1 FROM member_dues_payments mdp
                  WHERE mdp.member_id = m.id AND ${paymentFilter.where}
                )
              ORDER BY m.name ASC`,
        params: [...searchFilter.params, ...paymentFilter.params],
      },
      methods: {
        filename: "cotas-metodos-pagamento.csv",
        columns: [
          { key: "name", label: "Metodo" },
          { key: "payments_count", label: "Pagamentos" },
          { key: "total", label: "Total" },
        ],
        sql: `SELECT pm.name, COUNT(*) AS payments_count, SUM(mdp.amount) AS total
              FROM member_dues_payments mdp
              INNER JOIN payment_methods pm ON pm.id = mdp.payment_method_id
              INNER JOIN members m ON m.id = mdp.member_id
              WHERE ${paymentFilter.where} ${searchFilter.where}
              GROUP BY pm.id, pm.name
              ORDER BY total DESC`,
        params: [...paymentFilter.params, ...searchFilter.params],
      },
      monthly: {
        filename: "cotas-evolucao-mensal.csv",
        columns: [
          { key: "month", label: "Mes" },
          { key: "payments_count", label: "Pagamentos" },
          { key: "total", label: "Total" },
        ],
        sql: `SELECT DATE_FORMAT(mdp.paid_at, '%Y-%m') AS month, COUNT(*) AS payments_count, SUM(mdp.amount) AS total
              FROM member_dues_payments mdp
              INNER JOIN members m ON m.id = mdp.member_id
              WHERE ${paymentFilter.where} ${searchFilter.where}
              GROUP BY DATE_FORMAT(mdp.paid_at, '%Y-%m')
              ORDER BY month ASC`,
        params: [...paymentFilter.params, ...searchFilter.params],
      },
    };

    const definition = exports[type];
    if (!definition) {
      return res.redirect("/reports/dues");
    }

    const [rows] = await pool.execute(definition.sql, definition.params);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${definition.filename}"`);
    return res.send(rowsToCsv(definition.columns, rows));
  }),
);

app.get(
  "/reports/old",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const filters = dateFilters(req.query);
    const [salesByDay] = await pool.execute(
      `SELECT DATE_FORMAT(s.created_at, '%Y-%m-%d') AS day, COUNT(*) AS sales_count, SUM(s.total_amount) AS total
       FROM sales s
       WHERE s.status = 'completed' ${filters.where}
       GROUP BY DATE_FORMAT(s.created_at, '%Y-%m-%d')
       ORDER BY day DESC`,
      filters.params,
    );
    const [salesByProduct] = await pool.execute(
      `SELECT si.product_name, SUM(si.quantity) AS quantity, SUM(si.line_total) AS total
       FROM sale_items si
       INNER JOIN sales s ON s.id = si.sale_id
       WHERE s.status = 'completed' ${filters.where}
       GROUP BY si.product_name
       ORDER BY quantity DESC`,
      filters.params,
    );
    const [salesByEmployee] = await pool.execute(
      `SELECT u.name, COUNT(s.id) AS sales_count, SUM(s.total_amount) AS total
       FROM sales s
       INNER JOIN users u ON u.id = s.user_id
       WHERE s.status = 'completed' ${filters.where}
       GROUP BY u.id, u.name
       ORDER BY total DESC`,
      filters.params,
    );
    const [paymentTotals] = await pool.execute(
      `SELECT pm.name, COUNT(s.id) AS sales_count, SUM(s.total_amount) AS total
       FROM sales s
       INNER JOIN payment_methods pm ON pm.id = s.payment_method_id
       WHERE s.status = 'completed' ${filters.where}
       GROUP BY pm.id, pm.name
       ORDER BY total DESC`,
      filters.params,
    );
    const [lowStock] = await pool.execute(
      `SELECT p.*, c.name AS category_name
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       WHERE p.deleted_at IS NULL AND p.active = 1 AND p.stock <= p.low_stock_threshold
       ORDER BY p.stock ASC, p.name ASC`,
    );

    res.render("reports/index", {
      title: "Relatórios",
      filters: req.query,
      salesByDay,
      salesByProduct,
      salesByEmployee,
      paymentTotals,
      lowStock,
    });
  }),
);

app.use("/rides", createRidesRouter({ pool, whatsapp: whatsappService }));

app.use((req, res) => {
  if (!req.session.user) {
    return res.redirect("/login");
  }

  res.status(404).render("error", {
    title: "Página não encontrada",
    message: "A página pedida não existe.",
  });
});

app.use((error, req, res, next) => {
  console.error(error);
  res.status(500).render("error", {
    title: "Erro interno",
    message: "Ocorreu um erro. Verifique os dados introduzidos ou tente novamente.",
    layout: req.session && req.session.user ? "layout" : "auth-layout",
  });
});

app.listen(port, () => {
  console.log(`Bar POS disponível em http://localhost:${port}`);
  facebookService.startScheduler();
  defaultPasswords.refresh();
});
