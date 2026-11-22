import { Router } from "express";

import { requireAuth } from "../middlewares/auth.js";
import { listVisibleTickets } from "../services/tickets.service.js";

export const router = Router();

router.get("/tickets", requireAuth, async (req, res) => {
  const tickets = await listVisibleTickets(req.user);

  res.render("tickets", {
    user: req.user,
    tickets,
  });
});
