import { Router } from "express";
import { z } from "zod";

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

export const dashboardQuerySchema = z.strictObject({
  status: z.enum(["OUVERT", "EN_COURS", "RESOLU", "FERME"])
    .or(z.literal(""))
    .optional(),
  q: z.string().trim().max(100).optional(),
  page: z.string().regex(/^[1-9]\d*$/).max(10).optional(),
});

router.get("/admin/users", requireAuth, async (req, res) => {
  const accounts = await listUsersForAdmin(req.user);

  res.render("admin-users", {
    user: req.user,
    accounts,
  });
});

router.get("/tickets", requireAuth, async (req, res) => {
  const parsed = dashboardQuerySchema.safeParse(req.query);

  if (!parsed.success) {
    throw new HttpError(400, "Filtre invalide");
  }

  const selectedStatus = parsed.data.status ?? "";
  const selectedQuery = parsed.data.q ?? "";

  const result = await listVisibleTicketsPage(req.user, {
    status: selectedStatus || undefined,
    q: selectedQuery || undefined,
    page: Number(parsed.data.page ?? "1"),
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

function parseWebId(value) {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new HttpError(400, "Identifiant invalide");
  }

  const id = Number(value);

  if (!Number.isSafeInteger(id) || id > 2147483647) {
    throw new HttpError(400, "Identifiant invalide");
  }

  return id;
}

function parseHistoryCursor(value) {
  if (value === undefined) {
    return null;
  }

  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    throw new HttpError(400, "Pagination invalide");
  }

  const cursor = Number(value);

  if (!Number.isSafeInteger(cursor) || cursor > 2147483647) {
    throw new HttpError(400, "Pagination invalide");
  }

  return cursor;
}

router.get("/tickets/new", requireAuth, (req, res) => {
  res.render("new-ticket", { user: req.user });
});

router.get("/tickets/:id", requireAuth, async (req, res) => {
  const ticketId = parseWebId(req.params.id);

  const ticket = await getVisibleTicketById(req.user, ticketId);

  if (!ticket) {
    throw new HttpError(404, "Ticket introuvable");
  }

  const cursor = parseHistoryCursor(req.query.cursor);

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
