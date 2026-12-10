import { Router } from "express";
import { validate } from "../middlewares/validate.js";
import { idParamsSchema } from "../schemas/common.schema.js";
import { dashboardQuerySchema, ticketDetailQuerySchema } from "../schemas/ticket.schema.js";

import { requireAuth } from "../middlewares/auth.js";
import {
  getAllowedNextStatuses,
  getVisibleTicketById,
  listVisibleTicketsPage,
} from "../services/tickets.service.js";
import { listTicketComments } from "../services/comments.service.js";
import { listTicketHistory } from "../services/history.service.js";
import { listActiveTechnicians, listUsersForAdmin } from "../services/users.service.js";
import { HttpError } from "../HttpError.js";

export const router = Router();

export { dashboardQuerySchema } from "../schemas/ticket.schema.js";

const validateId = validate(idParamsSchema, "params", "Identifiant invalide");

router.get("/admin/users", requireAuth, async (req, res) => {
  const accounts = await listUsersForAdmin(req.user);

  res.render("admin-users", {
    user: req.user,
    accounts,
  });
});

router.get("/tickets", requireAuth, validate(dashboardQuerySchema, "query", "Filtre invalide"), async (req, res) => {
  const data = req.validated.query;

  const selectedStatus = data.status ?? "";
  const selectedQuery = data.q ?? "";

  const result = await listVisibleTicketsPage(req.user, {
    status: selectedStatus || undefined,
    q: selectedQuery || undefined,
    page: Number(data.page ?? "1"),
    pageSize: 20,
  });

  res.render("tickets", {
    user: req.user,
    tickets: result.tickets,
    total: result.total,
    page: result.page,
    totalPages: result.totalPages,
    selectedStatus,
    selectedQuery,
  });
});

router.get("/login", (req, res) => {
  if (req.user) {
    return res.redirect("/tickets");
  }

  res.render("login");
});

router.get("/register", (req, res) => {
  if (req.user) {
    return res.redirect("/tickets");
  }

  res.render("register");
});

router.get("/", (req, res) => {
  res.redirect(req.user ? "/tickets" : "/login");
});

router.get("/tickets/new", requireAuth, (req, res) => {
  res.render("new-ticket", { user: req.user });
});

router.get("/tickets/:id", requireAuth, validateId, validate(ticketDetailQuerySchema, "query", "Pagination invalide"), async (req, res) => {
  const { id: ticketId } = req.validated.params;

  const ticket = await getVisibleTicketById(req.user, ticketId);

  if (!ticket) {
    throw new HttpError(404, "Ticket introuvable");
  }

  const { cursor = null } = req.validated.query;

  const [comments, history] = await Promise.all([
    listTicketComments(req.user, ticketId),
    listTicketHistory(req.user, ticketId, 20, cursor),
  ]);

  const canAssign = req.user.role === "ADMIN";
  const technicians = canAssign
    ? await listActiveTechnicians()
    : [];

  res.render("ticket", {
    user: req.user,
    ticket,
    comments,
    history,
    allowedStatuses: getAllowedNextStatuses(req.user, ticket),
    canAssign,
    technicians,
  });
});
