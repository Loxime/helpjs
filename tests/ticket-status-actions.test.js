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
  ["RESOLU", "USER", 3, ["EN_COURS", "FERME"]],
  ["RESOLU", "TECH", 3, ["EN_COURS"]],
  ["RESOLU", "ADMIN", null, ["FERME"]],
  ["FERME", "ADMIN", 3, []],
];

for (const [status, role, technicianId, expected] of cases) {
  test(`Transitions ${status} / ${role} / technicien ${technicianId}`, () => {
    const actual = ticketsService.getAllowedNextStatuses(
      { id: 3, role },
      { status, technicianId }
    );

    assert.deepEqual(actual, expected);
  });
}
