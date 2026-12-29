const test = require("node:test");
const assert = require("node:assert/strict");

const { formatRideDate, isValidLocalDateTime, parseRide } = require("../src/lib/rides");
const { DEFAULTS, rideMessage, whatsappLink } = require("../src/services/whatsapp");

const FORM = { title: "Serra", starts_at: "2027-05-09T09:30", meeting_point: "Sede", price: "12,5", capacity: "10" };
const OPTIONS = { seatsTaken: 4, clubName: "Clube", money: (value) => `${value} EUR` };

test("ride dates are validated and keep the time that was typed", () => {
  assert.equal(isValidLocalDateTime("2027-02-30T10:00"), false);
  assert.equal(isValidLocalDateTime("2027-05-09T25:00"), false);
  assert.match(formatRideDate("2027-05-09T09:30"), /domingo.*maio.*09:30$/);
});

test("parseRide accepts optional fields and rejects invalid ones", () => {
  const { ride } = parseRide(FORM);
  assert.equal(ride.price, 12.5);
  assert.equal(ride.capacity, 10);
  assert.equal(ride.distance_km, null);
  for (const bad of [{ title: "" }, { starts_at: "x" }, { capacity: "-1" }, { distance_km: "1.5" }, { price: "abc" }]) {
    assert.ok(parseRide({ ...FORM, ...bad }).error);
  }
});

test("the WhatsApp message shows free places, full rides and cancellations", () => {
  const { ride } = parseRide({ ...FORM, description: "Trazer casaco & luvas" });
  const message = rideMessage(DEFAULTS, ride, OPTIONS);
  assert.match(message, /Lugares livres: 6 de 10/);
  assert.equal(new URL(whatsappLink(message)).searchParams.get("text"), message);
  const full = rideMessage(DEFAULTS, ride, { ...OPTIONS, seatsTaken: 10 });
  assert.match(full, /esgotada/);
  assert.doesNotMatch(full, /Queres ir/);
  assert.match(rideMessage(DEFAULTS, { ...ride, status: "cancelled" }, OPTIONS), /CANCELADO/);
});

test("custom WhatsApp texts are used and lines with empty fields are left out", () => {
  const { ride } = parseRide({ ...FORM, capacity: "", price: "0" });
  const settings = { ...DEFAULTS, ride_message: "Bora {{passeio}}!\nDestino: {{destino}}\n{{inscricao}}\n{{outro}}", ride_signup_text: "Liga" };
  assert.equal(rideMessage(settings, ride, OPTIONS), "Bora Serra!\nLiga\n{{outro}}");
  assert.doesNotMatch(rideMessage(DEFAULTS, ride, OPTIONS), /Destino|por pessoa|👥|\n{3}/);
});
