import { Router } from "express";
import { z } from "zod";

import { HttpError } from "../HttpError.js";
import { requireAuth } from "../middlewares/auth.js";
import {
  changeUserRole,
  deleteUserForAdmin,
  listUsersForAdmin,
} from "../services/users.service.js";

export const router = Router();

const roleSchema = z.strictObject({
  role: z.enum(["USER", "TECH", "ADMIN"]),
});

function parseUserId(rawId) {
  if (typeof rawId !== "string" || !/^[1-9]\d*$/.test(rawId)) {
    throw new HttpError(400, "Identifiant invalide");
  }

  const id = Number(rawId);

  if (!Number.isSafeInteger(id) || id > 2147483647) {
    throw new HttpError(400, "Identifiant invalide");
  }

  return id;
}

router.use(requireAuth);

router.use((req, res, next) => {
  if (req.user.role !== "ADMIN") {
    throw new HttpError(403, "Accès interdit");
  }

  next();
});

router.get("/users", async (req, res) => {
  const users = await listUsersForAdmin(req.user);

  res.json(users);
});

router.patch("/users/:id/role", async (req, res) => {
  const id = parseUserId(req.params.id);
  const parsed = roleSchema.safeParse(req.body);

  if (!parsed.success) {
    throw new HttpError(400, "Données invalides");
  }

  const updated = await changeUserRole(
    req.user,
    id,
    parsed.data.role
  );

  const io = req.app.get("realtime");

  if (io) {
    // Coupe immédiatement toutes les connexions du compte.
    io.in(`user:${id}`).disconnectSockets(true);
  }

  res.json(updated);
});


router.delete("/users/:id", async (req, res) => {
  const id = parseUserId(req.params.id);

  await deleteUserForAdmin(req.user, id);

  const io = req.app.get("realtime");

  if (io) {
    // La suppression métier est effective avant la révocation.
    io.in(`user:${id}`).disconnectSockets(true);
  }

  res.status(204).end();
});
