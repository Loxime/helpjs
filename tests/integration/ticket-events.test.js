import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { prisma } from "../../src/db.js";

assert.equal(
  process.env.DATABASE_URL,
  "file:/app/prisma/helpjs.test.db",
  "La base de test isolée est obligatoire"
);

after(async () => {
  await prisma.$disconnect();
});

async function withHistoryFixture(callback) {
  const actor = await prisma.user.create({
    data: {
      email: `history-${randomUUID()}@example.test`,
      passwordHash: "hash-fictif",
      role: "ADMIN",
    },
  });

  let ticket;

  try {
    ticket = await prisma.ticket.create({
      data: {
        title: "Ticket avec historique",
        description: "Historique des interventions de test",
        authorId: actor.id,
      },
    });

    await callback({ actor, ticket });
  } finally {
    if (ticket) {
      await prisma.ticket.deleteMany({
        where: { id: ticket.id },
      });
    }

    await prisma.user.delete({
      where: { id: actor.id },
    });
  }
}

test("Les événements conservent les anciennes et nouvelles valeurs", async () => {
  await withHistoryFixture(async ({ actor, ticket }) => {
    const statusEvent = await prisma.ticketEvent.create({
      data: {
        type: "STATUS_CHANGED",
        ticketId: ticket.id,
        actorId: actor.id,
        fromStatus: "OUVERT",
        toStatus: "EN_COURS",
      },
    });

    const assignmentEvent = await prisma.ticketEvent.create({
      data: {
        type: "ASSIGNMENT_CHANGED",
        ticketId: ticket.id,
        actorId: actor.id,
        toTechnicianId: 123,
      },
    });

    const history = await prisma.ticketEvent.findMany({
      where: { ticketId: ticket.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });

    assert.deepEqual(
      history.map((event) => event.id),
      [statusEvent.id, assignmentEvent.id]
    );

    assert.equal(history[0].fromStatus, "OUVERT");
    assert.equal(history[0].toStatus, "EN_COURS");
    assert.equal(history[0].actorId, actor.id);
    assert.ok(history[0].createdAt instanceof Date);

    assert.equal(history[1].fromTechnicianId, null);
    assert.equal(history[1].toTechnicianId, 123);
  });
});

test("La suppression d'un ticket supprime ses événements associés", async () => {
  await withHistoryFixture(async ({ actor, ticket }) => {
    await prisma.ticketEvent.create({
      data: {
        type: "STATUS_CHANGED",
        ticketId: ticket.id,
        actorId: actor.id,
        fromStatus: "OUVERT",
        toStatus: "EN_COURS",
      },
    });

    await prisma.ticket.delete({
      where: { id: ticket.id },
    });

    const count = await prisma.ticketEvent.count({
      where: { ticketId: ticket.id },
    });

    assert.equal(count, 0);
  });
});
