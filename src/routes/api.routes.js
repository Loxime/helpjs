import { Router } from "express";
import { validate } from "../middlewares/validate.js";
import { idParamsSchema } from "../schemas/common.schema.js";
import {
  assignmentSchema,
  commentSchema,
  createTicketSchema,
  historyQuerySchema,
  statusSchema,
  ticketListQuerySchema,
  updateTicketSchema,
} from "../schemas/ticket.schema.js";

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

export { ticketListQuerySchema } from "../schemas/ticket.schema.js";

const validateId = validate(idParamsSchema, "params", "Identifiant invalide");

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

router.use(requireAuth);

router.get("/", validate(ticketListQuerySchema, "query", "Filtre invalide"), async (req, res) => {
  const { status, q } = req.validated.query;

  const tickets = await listVisibleTickets(
    req.user,
    status,
    q
  );

  res.json(tickets);
});

router.post("/", validate(createTicketSchema), async (req, res) => {
  const ticket = await createTicket(req.user, req.validated.body);

  try {
    await notifyStaffOfNewTicket(req.app.get("realtime"), ticket);
  } catch {
    console.error("Notification temps réel indisponible");
  }

  res.status(201).json(ticket);
});

router.get("/:id", validateId, async (req, res) => {
  const { id } = req.validated.params;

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

  // Une prise en charge personnelle peut aussi changer le statut.
  if (technicianId === req.user.id && ticket.status === "EN_COURS") {
    await notifyStatusChange(req, ticket);
  }

  return ticket;
}

router.patch("/:id/assignment", validateId, validate(assignmentSchema), async (req, res) => {
  const { id } = req.validated.params;
  const data = req.validated.body;

  const ticket = await updateTicketAssignment(
    req,
    id,
    data.technicianId
  );

  res.json(ticket);
});

router.patch("/:id/status", validateId, validate(statusSchema), async (req, res) => {
  const { id } = req.validated.params;
  const data = req.validated.body;

  const ticket = await changeTicketStatus(
    req.user,
    id,
    data.status
  );

  await notifyStatusChange(req, ticket);

  res.json(ticket);
});

router.patch("/:id", validateId, validate(updateTicketSchema), async (req, res) => {
  const { id } = req.validated.params;
  const data = req.validated.body;

  if ("status" in data) {
    const ticket = await changeTicketStatus(
      req.user,
      id,
      data.status
    );

    await notifyStatusChange(req, ticket);

    return res.json(ticket);
  }

  const ticket = await updateTicketAssignment(
    req,
    id,
    data.technicianId
  );

  res.json(ticket);
});

router.get("/:id/comments", validateId, async (req, res) => {
  const { id } = req.validated.params;
  const comments = await listTicketComments(req.user, id);

  res.json(comments);
});

router.post("/:id/comments", validateId, validate(commentSchema), async (req, res) => {
  const { id } = req.validated.params;
  const data = req.validated.body;

  const comment = await createTicketComment(
    req.user,
    id,
    data.content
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

router.get("/:id/history", validateId, validate(historyQuerySchema, "query", "Pagination invalide"), async (req, res) => {
  const { id } = req.validated.params;
  const { limit = 20, cursor = null } = req.validated.query;

  const history = await listTicketHistory(
    req.user,
    id,
    limit,
    cursor
  );

  res.json(history);
});
