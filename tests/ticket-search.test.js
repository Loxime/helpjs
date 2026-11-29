import assert from "node:assert/strict";
import { test } from "node:test";

import { ticketListQuerySchema } from "../src/routes/api.routes.js";
import { buildVisibleTicketsWhere } from "../src/services/tickets.service.js";

test("Recherche : valide et nettoie les paramètres", () => {
  const parsed = ticketListQuerySchema.safeParse({
    status: "OUVERT",
    q: "  imprimante  ",
  });

  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.data, {
    status: "OUVERT",
    q: "imprimante",
  });
});

test("Recherche : refuse les paramètres invalides", () => {
  const invalidQueries = [
    { q: "" },
    { q: "   " },
    { q: "x".repeat(101) },
    { q: ["ticket", "incident"] },
    { q: { value: "ticket" } },
    { status: "INVALIDE" },
    { q: "ticket", unexpected: "value" },
  ];

  for (const query of invalidQueries) {
    assert.equal(
      ticketListQuerySchema.safeParse(query).success,
      false,
      JSON.stringify(query)
    );
  }
});

test("Recherche : conserve les permissions par rôle", () => {
  const user = { id: 7, role: "USER" };

  assert.deepEqual(
    buildVisibleTicketsWhere(user),
    { authorId: 7 }
  );

  for (const role of ["TECH", "ADMIN"]) {
    assert.deepEqual(
      buildVisibleTicketsWhere({ id: 7, role }),
      {}
    );
  }

  assert.throws(
    () => buildVisibleTicketsWhere({ id: 7, role: "UNKNOWN" }),
    { message: "Accès interdit" }
  );
});

test("Recherche : combine visibilité, statut et texte", () => {
  const search = {
    OR: [
      { title: { contains: "imprimante" } },
      { description: { contains: "imprimante" } },
    ],
  };

  assert.deepEqual(
    buildVisibleTicketsWhere(
      { id: 7, role: "USER" },
      "OUVERT",
      "imprimante"
    ),
    {
      authorId: 7,
      status: "OUVERT",
      ...search,
    }
  );

  assert.deepEqual(
    buildVisibleTicketsWhere(
      { id: 3, role: "TECH" },
      undefined,
      "imprimante"
    ),
    search
  );
});
