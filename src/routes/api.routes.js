import { Router } from "express";
import { z } from "zod";

import { HttpError } from "../HttpError.js";
import { notifyTicketSubscribers } from "../realtime/socket.js";
import { findActiveUserById } from "../services/users.service.js";
import { requireAuth } from "../middlewares/auth.js";
import { listTicketHistory } from "../services/history.service.js";
import { createTicketComment, listTicketComments } from "../services/comments.service.js";
import {
  assignTicket,
  changeTicketStatus,
  createTicket,
  getVisibleTicketById,
  listVisibleTickets,
} from "../services/tickets.service.js";

export const router = Router();

const createTicketSchema = z.object({
  title: z.string().trim().min(3).max(150),
  description: z.string().trim().min(10).max(5000),
  priority: z.enum(["BASSE", "NORMALE", "HAUTE"]).optional(),
});


async function notifyStaffOfNewTicket(io, ticket) {
  if (!io) {
    return;
  }

  const sockets = await io.in("staff").fetchSockets();

  const payload = {
    id: ticket.id,
    title: ticket.title,
    priority: ticket.priority,
    status: ticket.status,
    createdAt: ticket.createdAt,
  };

  await Promise.all(sockets.map(async (socket) => {
    const socketUser = socket.data.user;

    const currentUser = socketUser
      ? await findActiveUserById(socketUser.id)
      : null;

    if (
      !currentUser
      || currentUser.role !== socketUser.role
      || !["TECH", "ADMIN"].includes(currentUser.role)
    ) {
      socket.disconnect(true);
      return;
    }

    socket.emit("ticket:created", payload);
  }));
}

function parseTicketId(rawId) {
  if (typeof rawId !== "string" || !/^[1-9]\d*$/.test(rawId)) {
    throw new HttpError(400, "Identifiant invalide");
  }

  const id = Number(rawId);

  if (!Number.isSafeInteger(id) || id > 2147483647) {
    throw new HttpError(400, "Identifiant invalide");
  }

  return id;
}

const assignmentSchema = z.strictObject({
  technicianId: z.number().int().positive().max(2147483647).nullable(),
});

export const ticketListQuerySchema = z.strictObject({
  status: z.enum(["OUVERT", "EN_COURS", "RESOLU", "FERME"]).optional(),
  q: z.string().trim().min(1).max(100).optional(),
});

router.use(requireAuth);

router.get("/", async (req, res) => {
  const parsed = ticketListQuerySchema.safeParse(req.query);

  if (!parsed.success) {
    throw new HttpError(400, "Filtre invalide");
  }

  const tickets = await listVisibleTickets(
    req.user,
    parsed.data.status,
    parsed.data.q
  );

  res.json(tickets);
});

router.post("/", async (req, res) => {
  const parsed = createTicketSchema.safeParse(req.body);

  if (!parsed.success) {
    throw new HttpError(400, "Données invalides");
  }

  const ticket = await createTicket(req.user, parsed.data);

  try {
    await notifyStaffOfNewTicket(req.app.get("realtime"), ticket);
  } catch {
    console.error("Notification temps réel indisponible");
  }

  res.status(201).json(ticket);
});

router.get("/:id", async (req, res) => {
  const id = parseTicketId(req.params.id);

  const ticket = await getVisibleTicketById(req.user, id);

  if (!ticket) {
    throw new HttpError(404, "Ticket introuvable");
  }

  const comments = await listTicketComments(req.user, id);

  res.json({ ...ticket, comments });
});

async function notifyStatusChange(req, ticket) {
  try {
    await notifyTicketSubscribers(
      req.app.get("realtime"),
      ticket.id,
      "ticket:status-changed",
      {
        ticketId: ticket.id,
        status: ticket.status,
      }
    );
  } catch {
    console.error("Notification de statut indisponible");
  }
}

async function updateTicketAssignment(req, ticketId, technicianId) {
  const ticket = await assignTicket(
    req.user,
    ticketId,
    technicianId
  );

  // La prise en charge par un TECH change aussi le statut.
  if (req.user.role === "TECH" && ticket.status === "EN_COURS") {
    await notifyStatusChange(req, ticket);
  }

  return ticket;
}

router.patch("/:id/assignment", async (req, res) => {
  const id = parseTicketId(req.params.id);
  const parsed = assignmentSchema.safeParse(req.body);

  if (!parsed.success) {
    throw new HttpError(400, "Données invalides");
  }

  const ticket = await updateTicketAssignment(
    req,
    id,
    parsed.data.technicianId
  );

  res.json(ticket);
});

const statusSchema = z.strictObject({
  status: z.enum(["OUVERT", "EN_COURS", "RESOLU", "FERME"]),
});

router.patch("/:id/status", async (req, res) => {
  const id = parseTicketId(req.params.id);
  const parsed = statusSchema.safeParse(req.body);

  if (!parsed.success) {
    throw new HttpError(400, "Données invalides");
  }

  const ticket = await changeTicketStatus(
    req.user,
    id,
    parsed.data.status
  );

  await notifyStatusChange(req, ticket);

  res.json(ticket);
});

const updateTicketSchema = z.union([
  statusSchema,
  assignmentSchema,
]);

router.patch("/:id", async (req, res) => {
  const id = parseTicketId(req.params.id);
  const parsed = updateTicketSchema.safeParse(req.body);

  if (!parsed.success) {
    throw new HttpError(400, "Données invalides");
  }

  if ("status" in parsed.data) {
    const ticket = await changeTicketStatus(
      req.user,
      id,
      parsed.data.status
    );

    await notifyStatusChange(req, ticket);

    return res.json(ticket);
  }

  const ticket = await updateTicketAssignment(
    req,
    id,
    parsed.data.technicianId
  );

  res.json(ticket);
});

const commentSchema = z.strictObject({
  content: z.string().trim().min(1).max(2000),
});

router.get("/:id/comments", async (req, res) => {
  const id = parseTicketId(req.params.id);
  const comments = await listTicketComments(req.user, id);

  res.json(comments);
});

router.post("/:id/comments", async (req, res) => {
  const id = parseTicketId(req.params.id);
  const parsed = commentSchema.safeParse(req.body);

  if (!parsed.success) {
    throw new HttpError(400, "Données invalides");
  }

  const comment = await createTicketComment(
    req.user,
    id,
    parsed.data.content
  );

  try {
    await notifyTicketSubscribers(
      req.app.get("realtime"),
      id,
      "ticket:commented",
      comment
    );
  } catch {
    console.error("Notification de commentaire indisponible");
  }

  res.status(201).json(comment);
});

const historyQuerySchema = z.strictObject({
  limit: z.string().regex(/^[1-9]\d*$/).optional(),
  cursor: z.string().regex(/^[1-9]\d*$/).optional(),
});

router.get("/:id/history", async (req, res) => {
  const id = parseTicketId(req.params.id);
  const parsed = historyQuerySchema.safeParse(req.query);

  if (!parsed.success) {
    throw new HttpError(400, "Pagination invalide");
  }

  const limit = Number(parsed.data.limit ?? "20");
  const cursor = parsed.data.cursor === undefined
    ? null
    : Number(parsed.data.cursor);

  if (
    !Number.isSafeInteger(limit)
    || limit < 1
    || limit > 100
    || (cursor !== null && (
      !Number.isSafeInteger(cursor)
      || cursor < 1
      || cursor > 2147483647
    ))
  ) {
    throw new HttpError(400, "Pagination invalide");
  }

  const history = await listTicketHistory(
    req.user,
    id,
    limit,
    cursor
  );

  res.json(history);
});
