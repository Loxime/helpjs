import assert from "node:assert/strict";
import { test } from "node:test";
import { idParamsSchema } from "../src/schemas/common.schema.js";
import { historyQuerySchema, ticketDetailQuerySchema, updateTicketSchema } from "../src/schemas/ticket.schema.js";

test("Schéma ID : conversion décimale et bornes SQLite/Prisma", () => {
  assert.deepEqual(idParamsSchema.parse({ id: "2147483647" }), { id: 2147483647 });
  for (const id of ["0", "01", "-1", "1e2", "1.5", "2147483648", ["1"], 1]) {
    assert.equal(idParamsSchema.safeParse({ id }).success, false);
  }
});

test("Historique : limite et curseur numériques validés", () => {
  assert.deepEqual(historyQuerySchema.parse({ limit: "100", cursor: "2" }), { limit: 100, cursor: 2 });
  for (const query of [{ limit: "101" }, { limit: "0" }, { cursor: "2147483648" }, { cursor: ["1", "2"] }]) {
    assert.equal(historyQuerySchema.safeParse(query).success, false);
  }
});

test("Détail : navigation valide et paramètres ambigus refusés", () => {
  assert.deepEqual(ticketDetailQuerySchema.parse({ status: "OUVERT", q: " wifi ", page: "2", cursor: "3" }), {
    status: "OUVERT", q: "wifi", page: "2", cursor: 3,
  });
  for (const query of [{ status: "ROOT" }, { q: ["a", "b"] }, { page: "0" }, { unexpected: "1" }]) {
    assert.equal(ticketDetailQuerySchema.safeParse(query).success, false);
  }
});

test("PATCH : une seule mutation autorisée par requête", () => {
  assert.equal(updateTicketSchema.safeParse({ status: "FERME", technicianId: 1 }).success, false);
  assert.equal(updateTicketSchema.safeParse({ technicianId: null }).success, true);
  assert.equal(updateTicketSchema.safeParse({ status: "FERME" }).success, true);
});
