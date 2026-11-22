import { Router } from "express";

import { requireAuth } from "../middlewares/auth.js";
import { listVisibleTickets } from "../services/tickets.service.js";

export const router = Router();

router.use(requireAuth);

router.get("/", async (req, res) => {
  const tickets = await listVisibleTickets(req.user);

  res.json(tickets);
});
