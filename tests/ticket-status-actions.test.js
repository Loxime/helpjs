import { test } from "node:test";
import assert from "node:assert/strict";

import * as ticketsService from "../src/services/tickets.service.js";

const cases = [
  ["OUVERT", "USER", 3, []],
  ["OUVERT", "TECH", 3, ["EN_COURS"]],
  ["OUVERT", "ADMIN", 3, ["EN_COURS"]],
  ["OUVERT", "ADMIN", null, []],
  ["EN_COURS", "USER", 3, []],
  ["EN_COURS", "TECH", 3, ["RESOLU"]],
  ["EN_COURS", "ADMIN", 3, ["RESOLU"]],
  ["RESOLU", "USER", 3, ["OUVERT"], 3],
  ["RESOLU", "TECH", 3, ["FERME"], 4],
  ["RESOLU", "TECH", 3, ["OUVERT", "FERME"], 3],
  ["RESOLU", "ADMIN", null, ["FERME"]],
  ["RESOLU", "USER", 3, [], 4],
  ["RESOLU", "TECH", 5, [], 4],
  ["RESOLU", "ADMIN", 5, ["OUVERT", "FERME"], 3],
  ["FERME", "ADMIN", 3, []],
];

for (const [status, role, technicianId, expected, authorId = 4] of cases) {
  test(`Transitions ${status} / ${role} / technicien ${technicianId} / auteur ${authorId}`, () => {
    const actual = ticketsService.getAllowedNextStatuses(
      { id: 3, role },
      { status, technicianId, authorId }
    );

    assert.deepEqual(actual, expected);
  });
}
