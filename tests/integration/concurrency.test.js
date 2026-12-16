import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

assert.equal(
  process.env.DATABASE_URL,
  "file:/app/prisma/helpjs.test.db",
  "La base de test isolée est obligatoire"
);

const { prisma } = await import("../../src/db.js");
const { HttpError } = await import("../../src/HttpError.js");
const { assignTicket, changeTicketStatus } = await import(
  "../../src/services/tickets.service.js"
);
const { changeUserRole, deleteUserForAdmin } = await import(
  "../../src/services/users.service.js"
);
const { createTicketComment } = await import(
  "../../src/services/comments.service.js"
);

after(async () => {
  await prisma.$disconnect();
});

async function withFixture(callback) {
  const users = [];
  let ticket;

  try {
    for (const role of ["USER", "TECH", "TECH", "ADMIN"]) {
      users.push(await prisma.user.create({
        data: {
          email: `concurrency-${randomUUID()}@example.test`,
          passwordHash: "hash-fictif",
          role,
        },
      }));
    }

    const [owner, tech, otherTech, admin] = users;
    ticket = await prisma.ticket.create({
      data: {
        title: "Incident concurrent",
        description: "Test des opérations concurrentes",
        authorId: owner.id,
      },
    });

    await callback({ owner, tech, otherTech, admin, ticket });
  } finally {
    if (ticket) {
      await prisma.ticket.deleteMany({ where: { id: ticket.id } });
    }

    if (users.length > 0) {
      await prisma.user.deleteMany({
        where: { id: { in: users.map(user => user.id) } },
      });
    }
  }
}

function assertRejected(result, statuses) {
  assert.equal(result.status, "rejected");
  assert.ok(result.reason instanceof HttpError, String(result.reason));
  assert.ok(statuses.includes(result.reason.status));
}

function assertOneSuccess(results, rejectionStatuses) {
  const successes = results.filter(result => result.status === "fulfilled");
  assert.equal(successes.length, 1, results.map(result =>
    result.status === "fulfilled" ? "fulfilled" : String(result.reason)
  ).join(" / "));
  assertRejected(results.find(result => result.status === "rejected"), rejectionStatuses);
  return successes[0].value;
}

async function getEvents(ticketId) {
  return prisma.ticketEvent.findMany({
    where: { ticketId },
    orderBy: { id: "asc" },
  });
}

test("Concurrence : un seul technicien prend le ticket", async () => {
  await withFixture(async ({ tech, otherTech, ticket }) => {
    const results = await Promise.allSettled([
      assignTicket(tech, ticket.id, tech.id),
      assignTicket(otherTech, ticket.id, otherTech.id),
    ]);
    const winner = assertOneSuccess(results, [409]);
    const stored = await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } });
    const events = await getEvents(ticket.id);

    assert.equal(stored.status, "EN_COURS");
    assert.equal(stored.technicianId, winner.technicianId);
    assert.ok([tech.id, otherTech.id].includes(stored.technicianId));
    assert.deepEqual(events.map(event => event.type), [
      "ASSIGNMENT_CHANGED", "STATUS_CHANGED",
    ]);
    assert.equal(events[0].toTechnicianId, stored.technicianId);
    assert.equal(events[1].toStatus, "EN_COURS");
  });
});

test("Concurrence : la fermeture ne produit qu'une transition", async () => {
  await withFixture(async ({ tech, admin, ticket }) => {
    await prisma.ticket.update({
      where: { id: ticket.id },
      data: { status: "RESOLU", technicianId: tech.id },
    });

    assertOneSuccess(await Promise.allSettled([
      changeTicketStatus(admin, ticket.id, "FERME"),
      changeTicketStatus(admin, ticket.id, "FERME"),
    ]), [409]);

    const stored = await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } });
    const events = await getEvents(ticket.id);
    assert.equal(stored.status, "FERME");
    assert.equal(events.length, 1);
    assert.equal(events[0].fromStatus, "RESOLU");
    assert.equal(events[0].toStatus, "FERME");
  });
});

for (const [label, mutateUser] of [
  ["rétrogradation", (admin, tech) => changeUserRole(admin, tech.id, "USER")],
  ["suppression", (admin, tech) => deleteUserForAdmin(admin, tech.id)],
]) {
  test(`Concurrence : affectation et ${label} restent cohérentes`, async () => {
    await withFixture(async ({ admin, tech, ticket }) => {
      const results = await Promise.allSettled([
        assignTicket(admin, ticket.id, tech.id),
        mutateUser(admin, tech),
      ]);
      assertOneSuccess(results, [400, 409]);

      const stored = await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } });
      const target = await prisma.user.findUniqueOrThrow({ where: { id: tech.id } });
      const events = await getEvents(ticket.id);

      if (results[0].status === "fulfilled") {
        assertRejected(results[1], [409]);
        assert.equal(stored.technicianId, tech.id);
        assert.equal(target.role, "TECH");
        assert.equal(target.disabledAt, null);
        assert.equal(target.anonymizedAt, null);
        assert.equal(events.length, 1);
        assert.equal(events[0].toTechnicianId, tech.id);
      } else {
        assertRejected(results[0], [400, 409]);
        assert.equal(stored.technicianId, null);
        assert.equal(target.role, "USER");
        assert.equal(events.length, 0);
        if (label === "suppression") {
          assert.ok(target.disabledAt);
          assert.ok(target.anonymizedAt);
        } else {
          assert.equal(target.disabledAt, null);
          assert.equal(target.anonymizedAt, null);
        }
      }
    });
  });
}

test("Concurrence : commenter et fermer préservent les règles métier", async () => {
  await withFixture(async ({ owner, tech, admin, ticket }) => {
    await prisma.ticket.update({
      where: { id: ticket.id },
      data: { status: "RESOLU", technicianId: tech.id },
    });

    const [comment, closure] = await Promise.allSettled([
      createTicketComment(owner, ticket.id, "Dernier commentaire"),
      changeTicketStatus(admin, ticket.id, "FERME"),
    ]);
    assert.equal(closure.status, "fulfilled", String(closure.reason));
    const stored = await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } });
    const events = await getEvents(ticket.id);
    const comments = await prisma.comment.findMany({ where: { ticketId: ticket.id } });

    assert.equal(stored.status, "FERME");
    assert.equal(events.length, 1);
    assert.equal(events[0].toStatus, "FERME");
    if (comment.status === "fulfilled") {
      assert.equal(comments.length, 1);
      assert.equal(comments[0].id, comment.value.id);
      assert.ok(comments[0].createdAt <= events[0].createdAt);
    } else {
      assertRejected(comment, [409]);
      assert.equal(comments.length, 0);
    }

    await assert.rejects(
      createTicketComment(owner, ticket.id, "Commentaire interdit"),
      error => error instanceof HttpError && error.status === 409
    );
    assert.equal(await prisma.comment.count({ where: { ticketId: ticket.id } }), comments.length);
  });
});
