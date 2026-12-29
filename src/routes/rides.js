const express = require("express");
const asyncRoute = require("../lib/async-route");
const flash = require("../lib/flash");
const { parseInteger } = require("../lib/parsing");
const { formatRideDate, meetingPointUrl, parseRide, routeUrl, whatsappLink, whatsappMessage } = require("../lib/rides");
const { requireAdmin, requireAuth } = require("../middleware/auth");
const { localNow } = require("../services/facebook");

const RIDE_COLUMNS = `r.*, DATE_FORMAT(r.starts_at, '%Y-%m-%dT%H:%i') AS starts_at,
  (SELECT COALESCE(SUM(p.seats), 0) FROM ride_participants p WHERE p.ride_id = r.id) AS seats_taken`;
const FIELDS = ["title", "starts_at", "meeting_point", "destination", "map_url", "distance_km", "capacity", "price", "description"];

function createRidesRouter({ pool, appName }) {
  const router = express.Router();

  async function findRide(id) {
    const [[ride]] = await pool.execute(`SELECT ${RIDE_COLUMNS} FROM rides r WHERE r.id = ?`, [id]);
    return ride;
  }

  function notFound(res) {
    return res.status(404).render("error", { title: "Passeio não encontrado", message: "O passeio indicado não existe." });
  }

  router.use(requireAuth);

  router.get(
    "/",
    asyncRoute(async (req, res) => {
      const today = localNow(new Date(), process.env.APP_TIMEZONE || "Europe/Lisbon").isoDate;
      const [upcoming] = await pool.execute(`SELECT ${RIDE_COLUMNS} FROM rides r WHERE r.starts_at >= ? ORDER BY r.starts_at`, [today]);
      const [past] = await pool.execute(
        `SELECT ${RIDE_COLUMNS} FROM rides r WHERE r.starts_at < ? ORDER BY r.starts_at DESC LIMIT 50`,
        [today],
      );
      res.render("rides/index", { title: "Passeios", upcoming, past, formatRideDate });
    }),
  );

  router.get("/new", requireAdmin, (req, res) => {
    res.render("rides/form", { title: "Novo passeio", ride: null, action: "/rides" });
  });

  router.post(
    "/",
    requireAdmin,
    asyncRoute(async (req, res) => {
      const { ride, error } = parseRide(req.body);
      if (error) {
        flash(req, "error", error);
        return res.redirect("/rides/new");
      }
      const [result] = await pool.execute(
        `INSERT INTO rides (${FIELDS.join(", ")}) VALUES (${FIELDS.map(() => "?").join(", ")})`,
        FIELDS.map((field) => ride[field]),
      );
      flash(req, "success", "Passeio criado. Já o pode partilhar no WhatsApp.");
      return res.redirect(`/rides/${result.insertId}`);
    }),
  );

  router.get(
    "/:id",
    asyncRoute(async (req, res) => {
      const ride = await findRide(parseInteger(req.params.id));
      if (!ride) {
        return notFound(res);
      }
      const [participants] = await pool.execute(
        `SELECT p.*, m.name AS member_name, m.member_number FROM ride_participants p
         LEFT JOIN members m ON m.id = p.member_id
         WHERE p.ride_id = ? ORDER BY COALESCE(m.name, p.guest_name)`,
        [ride.id],
      );
      const [members] = await pool.execute(
        `SELECT id, name, member_number FROM members
         WHERE active = 1 AND id NOT IN (SELECT member_id FROM ride_participants WHERE ride_id = ? AND member_id IS NOT NULL)
         ORDER BY name`,
        [ride.id],
      );
      const message = whatsappMessage(ride, {
        seatsTaken: Number(ride.seats_taken),
        clubName: appName(),
        money: res.locals.money,
      });
      return res.render("rides/show", {
        title: ride.title,
        ride,
        participants,
        members,
        message,
        meetingPointUrl: meetingPointUrl(ride),
        routeUrl: routeUrl(ride),
        whatsappUrl: whatsappLink(message),
        formatRideDate,
      });
    }),
  );

  router.get(
    "/:id/edit",
    requireAdmin,
    asyncRoute(async (req, res) => {
      const ride = await findRide(parseInteger(req.params.id));
      return ride ? res.render("rides/form", { title: "Editar passeio", ride, action: `/rides/${ride.id}` }) : notFound(res);
    }),
  );

  router.post(
    "/:id",
    requireAdmin,
    asyncRoute(async (req, res) => {
      const current = await findRide(parseInteger(req.params.id));
      if (!current) {
        return notFound(res);
      }
      const { ride, error } = parseRide(req.body);
      if (error) {
        flash(req, "error", error);
        return res.redirect(`/rides/${current.id}/edit`);
      }
      await pool.execute(`UPDATE rides SET ${FIELDS.map((field) => `${field} = ?`).join(", ")} WHERE id = ?`, [
        ...FIELDS.map((field) => ride[field]),
        current.id,
      ]);
      flash(req, "success", "Passeio atualizado.");
      return res.redirect(`/rides/${current.id}`);
    }),
  );

  router.post(
    "/:id/status",
    requireAdmin,
    asyncRoute(async (req, res) => {
      const rideId = parseInteger(req.params.id);
      const status = req.body.status === "cancelled" ? "cancelled" : "scheduled";
      await pool.execute("UPDATE rides SET status = ? WHERE id = ?", [status, rideId]);
      flash(req, "success", status === "cancelled" ? "Passeio cancelado. Avise o grupo no WhatsApp." : "Passeio reativado.");
      return res.redirect(`/rides/${rideId}`);
    }),
  );

  router.post(
    "/:id/delete",
    requireAdmin,
    asyncRoute(async (req, res) => {
      const rideId = parseInteger(req.params.id);
      const [result] = await pool.execute(
        "DELETE FROM rides WHERE id = ? AND NOT EXISTS (SELECT 1 FROM ride_participants p WHERE p.ride_id = rides.id)",
        [rideId],
      );
      if (result.affectedRows === 0) {
        flash(req, "error", "Só pode apagar passeios sem inscritos. Se já não se realiza, cancele-o.");
        return res.redirect(`/rides/${rideId}`);
      }
      flash(req, "success", "Passeio apagado.");
      return res.redirect("/rides");
    }),
  );

  // Locks the ride so that two simultaneous registrations cannot exceed the capacity.
  async function addParticipant(rideId, { memberId, guestName, seats }) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [[ride]] = await connection.execute("SELECT capacity, status FROM rides WHERE id = ? FOR UPDATE", [rideId]);
      if (!ride || ride.status === "cancelled") {
        return "Este passeio não aceita inscrições.";
      }
      if (memberId) {
        const [[member]] = await connection.execute("SELECT id FROM members WHERE id = ? AND active = 1", [memberId]);
        if (!member) {
          return "O sócio indicado não existe ou está inativo.";
        }
      }
      const [[{ taken }]] = await connection.execute(
        "SELECT COALESCE(SUM(seats), 0) AS taken FROM ride_participants WHERE ride_id = ?",
        [rideId],
      );
      if (ride.capacity && Number(taken) + seats > ride.capacity) {
        return "Não há lugares suficientes neste passeio.";
      }
      await connection.execute("INSERT INTO ride_participants (ride_id, member_id, guest_name, seats) VALUES (?, ?, ?, ?)", [
        rideId,
        memberId,
        guestName,
        seats,
      ]);
      await connection.commit();
      return null;
    } catch (error) {
      if (error.code === "ER_DUP_ENTRY") {
        return "Este sócio já está inscrito.";
      }
      throw error;
    } finally {
      await connection.rollback();
      connection.release();
    }
  }

  router.post(
    "/:id/participants",
    asyncRoute(async (req, res) => {
      const rideId = parseInteger(req.params.id);
      const memberId = parseInteger(req.body.member_id) || null;
      const guestName = memberId ? null : String(req.body.guest_name || "").trim().slice(0, 120) || null;
      const error =
        memberId || guestName
          ? await addParticipant(rideId, { memberId, guestName, seats: req.body.passenger ? 2 : 1 })
          : "Escolha um sócio ou escreva o nome do convidado.";
      flash(req, error ? "error" : "success", error || "Inscrição registada.");
      return res.redirect(`/rides/${rideId}`);
    }),
  );

  router.post(
    "/:id/participants/:participantId",
    asyncRoute(async (req, res) => {
      const rideId = parseInteger(req.params.id);
      const key = [parseInteger(req.params.participantId), rideId];
      if (req.body.action === "remove") {
        await pool.execute("DELETE FROM ride_participants WHERE id = ? AND ride_id = ?", key);
        flash(req, "success", "Inscrição removida.");
      } else if (req.body.action === "paid" || req.body.action === "attended") {
        await pool.execute(`UPDATE ride_participants SET ${req.body.action} = ? WHERE id = ? AND ride_id = ?`, [
          req.body.value === "1" ? 1 : 0,
          ...key,
        ]);
      }
      return res.redirect(`/rides/${rideId}`);
    }),
  );

  return router;
}

module.exports = { createRidesRouter };
