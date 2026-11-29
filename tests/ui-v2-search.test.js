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

function renderDashboard(selectedStatus = "", selectedQuery = "") {
  return ejs.renderFile("src/views/tickets.ejs", {
    user,
    tickets,
    selectedStatus,
    selectedQuery,
  });
}

test("Recherche web : valide et normalise les paramètres", () => {
  const parsed = dashboardQuerySchema.safeParse({
    status: "OUVERT",
    q: "  imprimante  ",
  });

  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.data, {
    status: "OUVERT",
    q: "imprimante",
  });

  assert.equal(
    dashboardQuerySchema.safeParse({ q: "" }).success,
    true
  );
});

test("Recherche web : refuse les paramètres invalides", () => {
  const invalidQueries = [
    { q: "x".repeat(101) },
    { q: ["imprimante", "réseau"] },
    { q: { value: "imprimante" } },
    { status: "INVALIDE" },
    { unexpected: "value" },
  ];

  for (const query of invalidQueries) {
    assert.equal(
      dashboardQuerySchema.safeParse(query).success,
      false,
      JSON.stringify(query)
    );
  }
});

test("Recherche web : conserve le texte et le statut", async () => {
  const html = await renderDashboard("OUVERT", "imprimante");

  assert.match(html, /name="q"/);
  assert.match(html, /value="imprimante"/);
  assert.match(html, /name="status"/);

  assert.ok(
    html.includes(
      'href="/tickets/12?status=OUVERT&amp;q=imprimante"'
    )
  );
});

test("Recherche web : conserve les anciens liens sans recherche", async () => {
  const html = await renderDashboard("OUVERT");

  assert.ok(
    html.includes('href="/tickets/12?status=OUVERT"')
  );
});

test("Recherche web : échappe la saisie utilisateur", async () => {
  const html = await renderDashboard(
    "",
    '"><script>alert(1)</script>'
  );

  assert.ok(!html.includes('value=""><script>'));
  assert.ok(html.includes("&lt;script&gt;"));
});
