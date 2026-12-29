const { formatRideDate } = require("../lib/rides");
const { renderTemplate } = require("./email");

const DEFAULTS = {
  ride_message: `🏍️ *{{passeio}}*

📅 {{data}}
📍 Encontro: {{encontro}}
🏁 Destino: {{destino}}
🛣️ {{distancia}}
💶 {{preco}} por pessoa
👥 {{lugares}}

{{descricao}}

{{inscricao}}

{{clube}}`,
  ride_signup_text: "Queres ir? Responde a esta mensagem e diz se levas pendura.",
  ride_cancelled_message: `❌ *CANCELADO: {{passeio}}*

O passeio de {{data}} foi cancelado.

{{clube}}`,
};

const PLACEHOLDERS = [
  { key: "passeio", description: "Nome do passeio" },
  { key: "data", description: "Data e hora" },
  { key: "encontro", description: "Ponto de encontro" },
  { key: "destino", description: "Destino" },
  { key: "distancia", description: "Distância em km" },
  { key: "preco", description: "Preço por pessoa" },
  { key: "lugares", description: "Lugares livres ou lotação esgotada" },
  { key: "descricao", description: "Descrição do passeio" },
  { key: "inscricao", description: "Texto de inscrição, só enquanto houver lugares" },
  { key: "clube", description: "Nome da aplicação / clube" },
];

// Leaves out the lines whose fields are all empty, such as "Destino:" on a ride without one.
function renderMessage(template, variables) {
  return String(template)
    .split("\n")
    .filter((line) => {
      const keys = [...line.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((match) => match[1]).filter((key) => key in variables);
      return keys.length === 0 || keys.some((key) => variables[key]);
    })
    .map((line) => renderTemplate(line, variables))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function rideMessage(settings, ride, { seatsTaken, clubName, money }) {
  const free = ride.capacity ? Math.max(0, ride.capacity - seatsTaken) : null;
  let places = "";
  if (free !== null) {
    places = free > 0 ? `Lugares livres: ${free} de ${ride.capacity}` : "Lotação esgotada";
  }
  return renderMessage(ride.status === "cancelled" ? settings.ride_cancelled_message : settings.ride_message, {
    passeio: ride.title,
    data: formatRideDate(ride.starts_at),
    encontro: ride.meeting_point,
    destino: ride.destination || "",
    distancia: ride.distance_km ? `${ride.distance_km} km` : "",
    preco: Number(ride.price) > 0 ? money(ride.price) : "",
    lugares: places,
    descricao: ride.description || "",
    inscricao: free === 0 ? "" : settings.ride_signup_text,
    clube: clubName,
  });
}

// Without a phone number, WhatsApp asks which contact or group should receive the message.
function whatsappLink(message) {
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

function createWhatsappService({ pool, appName }) {
  async function getSettings() {
    const [[row]] = await pool.execute("SELECT * FROM whatsapp_settings WHERE id = 1");
    return Object.fromEntries(Object.entries(DEFAULTS).map(([key, text]) => [key, (row && row[key]) || text]));
  }

  // An empty text, or one equal to the default, is stored as NULL and follows the default.
  async function saveSettings(body) {
    const values = Object.keys(DEFAULTS).map((key) => {
      const text = String(body[key] || "").replace(/\r\n/g, "\n").trim();
      return text && text !== DEFAULTS[key] ? text : null;
    });
    if (values.some((text) => text && text.length > 2000)) {
      throw new RangeError("Cada texto pode ter no máximo 2000 caracteres.");
    }
    await pool.execute(
      `INSERT INTO whatsapp_settings (id, ride_message, ride_signup_text, ride_cancelled_message) VALUES (1, ?, ?, ?)
       ON DUPLICATE KEY UPDATE ride_message = VALUES(ride_message), ride_signup_text = VALUES(ride_signup_text),
         ride_cancelled_message = VALUES(ride_cancelled_message)`,
      values,
    );
  }

  async function messageForRide(ride, money) {
    return rideMessage(await getSettings(), ride, { seatsTaken: Number(ride.seats_taken || 0), clubName: appName(), money });
  }

  function preview(settings, money) {
    const ride = {
      title: "Passeio de exemplo",
      starts_at: `${new Date().getFullYear() + 1}-05-09T09:30`,
      meeting_point: "Sede do clube",
      destination: "Serra da Estrela",
      distance_km: 120,
      price: 10,
      capacity: 20,
      description: "Almoço incluído.",
    };
    const options = { seatsTaken: 5, clubName: appName(), money };
    return { announcement: rideMessage(settings, ride, options), cancelled: rideMessage(settings, { ...ride, status: "cancelled" }, options) };
  }

  return { getSettings, messageForRide, preview, saveSettings };
}

module.exports = { DEFAULTS, PLACEHOLDERS, createWhatsappService, rideMessage, whatsappLink };
