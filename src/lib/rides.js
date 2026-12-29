// Ride times are local wall-clock strings ("YYYY-MM-DDTHH:MM"), so they are never converted between time zones.
function isValidLocalDateTime(value) {
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) {
    return false;
  }
  const date = new Date(`${value}:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 16) === value && Number(match[1]) >= 2000;
}

function formatRideDate(startsAt) {
  const text = new Intl.DateTimeFormat("pt-PT", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${startsAt}:00Z`),
  );
  return `${text}, ${startsAt.slice(11)}`;
}

// Accepts only links to Google Maps, because the link is sent to the whole group.
function isGoogleMapsUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    return false;
  }
  const isGoogle = /^(www\.)?google\.(com|[a-z]{2}|com?\.[a-z]{2})$/.test(url.hostname);
  return (
    url.hostname === "maps.app.goo.gl" ||
    url.hostname === "maps.google.com" ||
    ((isGoogle || url.hostname === "goo.gl") && /^\/maps(\/|$)/.test(url.pathname))
  );
}

function meetingPointUrl(ride) {
  return `https://www.google.com/maps/search/?${new URLSearchParams({ api: "1", query: ride.meeting_point })}`;
}

// The route drawn by the organiser wins over the one generated from the meeting point to the destination.
function routeUrl(ride) {
  if (ride.map_url) {
    return ride.map_url;
  }
  if (!ride.destination) {
    return null;
  }
  const params = { api: "1", origin: ride.meeting_point, destination: ride.destination, travelmode: "driving" };
  return `https://www.google.com/maps/dir/?${new URLSearchParams(params)}`;
}

// Validates the form. Returns { ride } or { error }.
function parseRide(body) {
  const text = (value) => String(value || "").trim();
  const ride = {
    title: text(body.title),
    starts_at: text(body.starts_at),
    meeting_point: text(body.meeting_point),
    destination: text(body.destination) || null,
    map_url: text(body.map_url) || null,
    distance_km: text(body.distance_km) ? Number(body.distance_km) : null,
    capacity: text(body.capacity) ? Number(body.capacity) : null,
    price: Number(text(body.price).replace(",", ".") || 0),
    description: text(body.description).replace(/\r\n/g, "\n") || null,
  };
  const validCount = (value) => value === null || (Number.isInteger(value) && value > 0 && value <= 100000);

  if (!ride.title || ride.title.length > 120 || !ride.meeting_point || ride.meeting_point.length > 190) {
    return { error: "Indique o nome do passeio e o ponto de encontro." };
  }
  if (!isValidLocalDateTime(ride.starts_at)) {
    return { error: "Indique uma data e hora válidas." };
  }
  if (ride.map_url && (ride.map_url.length > 1000 || !isGoogleMapsUrl(ride.map_url))) {
    return { error: "O link da rota tem de ser um link do Google Maps, começado por https://." };
  }
  if (!validCount(ride.distance_km) || !validCount(ride.capacity)) {
    return { error: "A distância e a lotação têm de ser números inteiros positivos." };
  }
  if (!Number.isFinite(ride.price) || ride.price < 0 || ride.price > 99999) {
    return { error: "Indique um preço válido." };
  }
  if ((ride.destination || "").length > 190 || (ride.description || "").length > 1000) {
    return { error: "O destino ou a descrição são demasiado longos." };
  }
  return { ride };
}

function whatsappMessage(ride, { seatsTaken, clubName, money }) {
  if (ride.status === "cancelled") {
    return `❌ *CANCELADO: ${ride.title}*\n\nO passeio de ${formatRideDate(ride.starts_at)} foi cancelado.\n\n${clubName}`;
  }
  const lines = [`🏍️ *${ride.title}*`, "", `📅 ${formatRideDate(ride.starts_at)}`, `📍 Encontro: ${ride.meeting_point}`, meetingPointUrl(ride)];
  const route = routeUrl(ride);
  if (ride.destination) lines.push(`🏁 Destino: ${ride.destination}`);
  if (route) lines.push(`🗺️ Rota: ${route}`);
  if (ride.distance_km) lines.push(`🛣️ ${ride.distance_km} km`);
  if (Number(ride.price) > 0) lines.push(`💶 ${money(ride.price)} por pessoa`);
  if (ride.capacity) {
    const free = Math.max(0, ride.capacity - seatsTaken);
    lines.push(free > 0 ? `👥 Lugares livres: ${free} de ${ride.capacity}` : "👥 Lotação esgotada");
  }
  if (ride.description) lines.push("", ride.description);
  if (!ride.capacity || seatsTaken < ride.capacity) {
    lines.push("", "Queres ir? Responde a esta mensagem e diz se levas pendura.");
  }
  lines.push("", clubName);
  return lines.join("\n");
}

// Without a phone number, WhatsApp asks which contact or group should receive the message.
function whatsappLink(message) {
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

module.exports = { formatRideDate, isGoogleMapsUrl, isValidLocalDateTime, meetingPointUrl, parseRide, routeUrl, whatsappLink, whatsappMessage };
