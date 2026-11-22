import { Router } from "express";
import { z } from "zod";

import { HttpError } from "../HttpError.js";
import { requireAuth } from "../middlewares/auth.js";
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

router.use(requireAuth);

router.get("/", async (req, res) => {
  const tickets = await listVisibleTickets(req.user);

  res.json(tickets);
});

router.post("/", async (req, res) => {
  const parsed = createTicketSchema.safeParse(req.body);

  if (!parsed.success) {
    throw new HttpError(400, "Données invalides");
  }

  const ticket = await createTicket(req.user, parsed.data);

  res.status(201).json(ticket);
});

router.get("/:id", async (req, res) => {
  const id = parseTicketId(req.params.id);

  const ticket = await getVisibleTicketById(req.user, id);

  if (!ticket) {
    throw new HttpError(404, "Ticket introuvable");
  }

  res.json(ticket);
});

router.patch("/:id/assignment", async (req, res) => {
  const id = parseTicketId(req.params.id);
  const parsed = assignmentSchema.safeParse(req.body);

  if (!parsed.success) {
    throw new HttpError(400, "Données invalides");
  }

  const ticket = await assignTicket(
    req.user,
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

  res.json(ticket);
});
