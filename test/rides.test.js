const test = require("node:test");
const assert = require("node:assert/strict");

const { formatRideDate, isGoogleMapsUrl, meetingPointUrl, routeUrl, isValidLocalDateTime, parseRide, whatsappLink, whatsappMessage } = require("../src/lib/rides");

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
  const message = whatsappMessage(ride, OPTIONS);
  assert.match(message, /Lugares livres: 6 de 10/);
  assert.equal(new URL(whatsappLink(message)).searchParams.get("text"), message);
  const full = whatsappMessage(ride, { ...OPTIONS, seatsTaken: 10 });
  assert.match(full, /esgotada/);
  assert.doesNotMatch(full, /Queres ir/);
  assert.match(whatsappMessage({ ...ride, status: "cancelled" }, OPTIONS), /CANCELADO/);
});

test("only Google Maps links are accepted as a route", () => {
  for (const url of ["https://maps.app.goo.gl/abc", "https://www.google.com/maps/dir/A/B", "https://www.google.pt/maps/@1,2", "https://goo.gl/maps/x"]) {
    assert.equal(isGoogleMapsUrl(url), true, url);
  }
  for (const url of ["javascript:alert(1)", "http://www.google.com/maps/x", "https://google.com.evil.pt/maps/x", "https://www.google.com/url?q=x", "https://www.google.com@evil.pt/maps/", "x"]) {
    assert.equal(isGoogleMapsUrl(url), false, url);
  }
  assert.ok(parseRide({ ...FORM, map_url: "https://evil.pt/maps" }).error);
});

test("map links are generated, and a pasted route wins", () => {
  const { ride } = parseRide({ ...FORM, meeting_point: "Praça & Café, Seia" });
  assert.equal(new URL(meetingPointUrl(ride)).searchParams.get("query"), "Praça & Café, Seia");
  assert.equal(routeUrl(ride), null);
  const generated = new URL(routeUrl({ ...ride, destination: "Torre" }));
  assert.equal(generated.searchParams.get("origin"), "Praça & Café, Seia");
  assert.equal(generated.searchParams.get("destination"), "Torre");
  const map_url = "https://maps.app.goo.gl/abc";
  assert.equal(routeUrl({ ...ride, destination: "Torre", map_url }), map_url);
  assert.ok(whatsappMessage({ ...ride, map_url }, OPTIONS).includes(map_url));
});
