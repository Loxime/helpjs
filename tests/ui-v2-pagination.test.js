import assert from "node:assert/strict";
import { test } from "node:test";
import ejs from "ejs";

import { dashboardQuerySchema } from "../src/routes/web.routes.js";

const user = {
  id: 1,
  role: "USER",
  email: "demo.user@helpjs.invalid",
};

const tickets = [{
  id: 12,
  title: "Imprimante hors service",
  description: "L'imprimante ne démarre plus.",
  priority: "HAUTE",
  status: "OUVERT",
  commentCount: 0,
  technicianId: null,
  createdAt: new Date("2026-11-29T10:00:00Z"),
}];

function renderDashboard(overrides = {}) {
  return ejs.renderFile("src/views/tickets.ejs", {
    user,
    tickets,
    selectedStatus: "OUVERT",
    selectedQuery: "imprimante",
    total: 41,
    page: 2,
    totalPages: 3,
    ...overrides,
  });
}

test("Pagination web : valide le numéro de page", () => {
  const parsed = dashboardQuerySchema.safeParse({
    status: "OUVERT",
    q: "imprimante",
    page: "2",
  });

  assert.equal(parsed.success, true);
  assert.equal(parsed.data.page, "2");

  for (const page of [
    "",
    "0",
    "-1",
    "01",
    "1.5",
    "abc",
    "99999999999",
  ]) {
    assert.equal(
      dashboardQuerySchema.safeParse({ page }).success,
      false,
      `Page invalide acceptée : ${page}`
    );
  }

  assert.equal(
    dashboardQuerySchema.safeParse({
      page: ["1", "2"],
    }).success,
    false
  );
});

test("Pagination web : conserve recherche et statut", async () => {
  const html = await renderDashboard();

  assert.ok(html.includes(
    'href="/tickets/12?status=OUVERT&amp;q=imprimante&amp;page=2"'
  ));

  assert.ok(html.includes(
    'href="/tickets?status=OUVERT&amp;q=imprimante"'
  ));

  assert.ok(html.includes(
    'href="/tickets?status=OUVERT&amp;q=imprimante&amp;page=3"'
  ));

  assert.match(html, /Page 2 sur 3/);
});

test("Pagination web : première page sans paramètre superflu", async () => {
  const html = await renderDashboard({
    page: 1,
    totalPages: 1,
    total: 1,
  });

  assert.ok(html.includes(
    'href="/tickets/12?status=OUVERT&amp;q=imprimante"'
  ));

  assert.doesNotMatch(html, /class="ticket-pagination"/);
  assert.match(html, /1 ticket\(s\) accessibles/);
});

test("Pagination web : page hors limites", async () => {
  const html = await renderDashboard({
    tickets: [],
    page: 100,
    totalPages: 3,
  });

  assert.match(html, /Page inexistante/);
  assert.match(html, /Retour à la première page/);
});
