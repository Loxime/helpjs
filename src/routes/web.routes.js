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
