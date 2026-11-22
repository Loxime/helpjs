import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import request from "supertest";

import { app } from "../../src/app.js";
import { prisma } from "../../src/db.js";
import { signToken } from "../../src/services/auth.service.js";

assert.equal(
  process.env.DATABASE_URL,
  "file:/app/prisma/helpjs.test.db",
  "La base de test isolée est obligatoire"
);

after(async () => {
  await prisma.$disconnect();
});

function getTickets(user, claimedRole = user.role) {
  const token = signToken({
    id: user.id,
    email: user.email,
    role: claimedRole,
  });

  return request(app)
    .get("/api/tickets")
    .set("Cookie", `token=${token}`);
}

async function withFixture(callback) {
  const userIds = [];
  const ticketIds = [];

  async function createUser(role) {
    const user = await prisma.user.create({
      data: {
        email: `ticket-${randomUUID()}@example.test`,
        passwordHash: "hash-fictif",
        role,
      },
    });

    userIds.push(user.id);
    return user;
  }

  async function createTicket(author, technician = null) {
    const ticket = await prisma.ticket.create({
      data: {
        title: `Incident ${randomUUID()}`,
        description: "Description du ticket de test",
        authorId: author.id,
        technicianId: technician?.id ?? null,
      },
    });

    ticketIds.push(ticket.id);
    return ticket;
  }

  try {
    const owner = await createUser("USER");
    const other = await createUser("USER");
    const tech = await createUser("TECH");
    const admin = await createUser("ADMIN");
    const empty = await createUser("USER");

    const ownAssigned = await createTicket(owner, tech);
    const ownUnassigned = await createTicket(owner);
    const otherAssigned = await createTicket(other, tech);
    const otherUnassigned = await createTicket(other);

    return await callback({
      owner,
      other,
      tech,
      admin,
      empty,
      ownAssigned,
      ownUnassigned,
      otherAssigned,
      otherUnassigned,
    });
  } finally {
    if (ticketIds.length > 0) {
      await prisma.ticket.deleteMany({
        where: { id: { in: ticketIds } },
      });
    }

    if (userIds.length > 0) {
      await prisma.user.deleteMany({
        where: { id: { in: userIds } },
      });
    }
  }
}

function sortedIds(tickets) {
  return tickets.map((ticket) => ticket.id).sort((a, b) => a - b);
}

test("USER consulte uniquement ses tickets", async () => {
  await withFixture(async (data) => {
    const response = await getTickets(data.owner);

    assert.equal(response.status, 200);
    assert.deepEqual(
      sortedIds(response.body),
      [data.ownAssigned.id, data.ownUnassigned.id]
        .sort((a, b) => a - b)
    );

    assert.ok(response.body.every(
      (ticket) => ticket.authorId === data.owner.id
    ));
  });
});

test("TECH consulte uniquement les tickets assignés", async () => {
  await withFixture(async (data) => {
    const response = await getTickets(data.tech);

    assert.equal(response.status, 200);
    assert.deepEqual(
      sortedIds(response.body),
      [data.ownAssigned.id, data.otherAssigned.id]
        .sort((a, b) => a - b)
    );
  });
});

test("ADMIN peut consulter tous les tickets", async () => {
  await withFixture(async (data) => {
    const response = await getTickets(data.admin);

    assert.equal(response.status, 200);

    const ids = sortedIds(response.body);

    for (const ticket of [
      data.ownAssigned,
      data.ownUnassigned,
      data.otherAssigned,
      data.otherUnassigned,
    ]) {
      assert.ok(ids.includes(ticket.id));
    }

    assert.ok(response.body.every(
      (ticket) => !("passwordHash" in ticket)
    ));
  });
});

test("Un rôle ADMIN forgé dans le JWT ne donne aucun privilège", async () => {
  await withFixture(async (data) => {
    const response = await getTickets(data.owner, "ADMIN");

    assert.equal(response.status, 200);

    assert.deepEqual(
      sortedIds(response.body),
      [data.ownAssigned.id, data.ownUnassigned.id]
        .sort((a, b) => a - b)
    );
  });
});

test("Un utilisateur sans ticket reçoit une liste vide", async () => {
  await withFixture(async (data) => {
    const response = await getTickets(data.empty);

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, []);
  });
});
