import { Router } from "express";
import { validate } from "../middlewares/validate.js";
import { idParamsSchema } from "../schemas/common.schema.js";
import { roleUpdateSchema } from "../schemas/user.schema.js";

import { HttpError } from "../HttpError.js";
import { requireAuth } from "../middlewares/auth.js";
import {
  changeUserRole,
  deleteUserForAdmin,
  listUsersForAdmin,
} from "../services/users.service.js";

export const router = Router();

const validateId = validate(idParamsSchema, "params", "Identifiant invalide");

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

router.patch("/users/:id/role", validateId, validate(roleUpdateSchema), async (req, res) => {
  const { id } = req.validated.params;

  const updated = await changeUserRole(
    req.user,
    id,
    req.validated.body.role
  );

  const io = req.app.get("realtime");

  if (io) {
    // Coupe immédiatement toutes les connexions du compte.
    io.in(`user:${id}`).disconnectSockets(true);
  }

  res.json(updated);
});


router.delete("/users/:id", validateId, async (req, res) => {
  const { id } = req.validated.params;

  await deleteUserForAdmin(req.user, id);

  const io = req.app.get("realtime");

  if (io) {
    // La suppression métier est effective avant la révocation.
    io.in(`user:${id}`).disconnectSockets(true);
  }

  res.status(204).end();
});
