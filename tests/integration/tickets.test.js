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

function postTicketAs(user, body, claimedRole = user.role) {
  const token = signToken({
    id: user.id,
    email: user.email,
    role: claimedRole,
  });

  return request(app)
    .post("/api/tickets")
    .set("Origin", "http://127.0.0.1:3000")
    .set("Cookie", `token=${token}`)
    .send(body);
}

function ticketBody(title, overrides = {}) {
  return {
    title,
    description: "Description détaillée du problème rencontré.",
    ...overrides,
  };
}

async function withCreationFixture(callback) {
  return withFixture(async (data) => {
    const title = `Nouveau ticket ${randomUUID()}`;

    try {
      await callback({ ...data, title });
    } finally {
      await prisma.ticket.deleteMany({
        where: { title },
      });
    }
  });
}

test("POST /api/tickets crée un ticket pour son auteur", async () => {
  await withCreationFixture(async ({ owner, title }) => {
    const response = await postTicketAs(owner, ticketBody(title));

    assert.equal(response.status, 201);
    assert.equal(response.body.title, title);
    assert.equal(response.body.authorId, owner.id);
    assert.equal(response.body.priority, "NORMALE");
    assert.equal(response.body.status, "OUVERT");
    assert.equal(response.body.technicianId, null);
    assert.equal(typeof response.body.id, "number");

    const stored = await prisma.ticket.findUnique({
      where: { id: response.body.id },
    });

    assert.ok(stored);
    assert.equal(stored.authorId, owner.id);
  });
});

test("POST /api/tickets accepte une priorité valide", async () => {
  await withCreationFixture(async ({ owner, title }) => {
    const response = await postTicketAs(
      owner,
      ticketBody(title, { priority: "HAUTE" })
    );

    assert.equal(response.status, 201);
    assert.equal(response.body.priority, "HAUTE");
  });
});

test("POST /api/tickets ignore les champs métier imposés par le client", async () => {
  await withCreationFixture(async ({
    owner,
    other,
    tech,
    title,
  }) => {
    const response = await postTicketAs(
      owner,
      ticketBody(title, {
        authorId: other.id,
        technicianId: tech.id,
        status: "FERME",
      }),
      "ADMIN"
    );

    assert.equal(response.status, 201);
    assert.equal(response.body.authorId, owner.id);
    assert.equal(response.body.technicianId, null);
    assert.equal(response.body.status, "OUVERT");
  });
});

test("POST /api/tickets refuse les données invalides", async () => {
  await withFixture(async ({ owner }) => {
    const valid = ticketBody(`Ticket ${randomUUID()}`);

    const invalidBodies = [
      {},
      { ...valid, title: "  " },
      { ...valid, title: "T".repeat(151) },
      { ...valid, description: "Court" },
      { ...valid, description: "D".repeat(5001) },
      { ...valid, priority: "CRITIQUE" },
    ];

    for (const body of invalidBodies) {
      const response = await postTicketAs(owner, body);

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Données invalides");
    }
  });
});

test("POST /api/tickets refuse un utilisateur non connecté", async () => {
  const response = await request(app)
    .post("/api/tickets")
    .set("Origin", "http://127.0.0.1:3000")
    .send(ticketBody("Ticket sans connexion"));

  assert.equal(response.status, 401);
});

function getTicketAs(user, ticketId, claimedRole = user.role) {
  const token = signToken({
    id: user.id,
    email: user.email,
    role: claimedRole,
  });

  return request(app)
    .get(`/api/tickets/${ticketId}`)
    .set("Cookie", `token=${token}`);
}

test("GET /api/tickets/:id : USER consulte son ticket", async () => {
  await withFixture(async ({ owner, ownUnassigned }) => {
    const response = await getTicketAs(owner, ownUnassigned.id);

    assert.equal(response.status, 200);
    assert.equal(response.body.id, ownUnassigned.id);
    assert.equal(response.body.authorId, owner.id);
    assert.equal(response.body.status, "OUVERT");
    assert.equal("passwordHash" in response.body, false);
  });
});

test("GET /api/tickets/:id : TECH consulte un ticket assigné", async () => {
  await withFixture(async ({ tech, otherAssigned }) => {
    const response = await getTicketAs(tech, otherAssigned.id);

    assert.equal(response.status, 200);
    assert.equal(response.body.id, otherAssigned.id);
  });
});

test("GET /api/tickets/:id : ADMIN consulte un ticket", async () => {
  await withFixture(async ({ admin, otherUnassigned }) => {
    const response = await getTicketAs(admin, otherUnassigned.id);

    assert.equal(response.status, 200);
    assert.equal(response.body.id, otherUnassigned.id);
  });
});

test("GET /api/tickets/:id : USER ne consulte pas le ticket d'un autre", async () => {
  await withFixture(async ({ owner, otherUnassigned }) => {
    const response = await getTicketAs(owner, otherUnassigned.id);

    assert.equal(response.status, 404);
    assert.equal(response.body.error, "Ticket introuvable");
  });
});

test("GET /api/tickets/:id : TECH ne consulte pas un ticket non assigné", async () => {
  await withFixture(async ({ tech, ownUnassigned }) => {
    const response = await getTicketAs(tech, ownUnassigned.id);

    assert.equal(response.status, 404);
    assert.equal(response.body.error, "Ticket introuvable");
  });
});

test("GET /api/tickets/:id : un rôle ADMIN falsifié est ignoré", async () => {
  await withFixture(async ({ owner, otherUnassigned }) => {
    const response = await getTicketAs(
      owner,
      otherUnassigned.id,
      "ADMIN"
    );

    assert.equal(response.status, 404);
    assert.equal(response.body.error, "Ticket introuvable");
  });
});

test("GET /api/tickets/:id : identifiants invalides refusés", async () => {
  await withFixture(async ({ owner }) => {
    for (const id of [
      "abc",
      "0",
      "-1",
      "1.5",
      "9007199254740992",
    ]) {
      const response = await getTicketAs(owner, id);

      assert.equal(response.status, 400, `Identifiant : ${id}`);
      assert.equal(response.body.error, "Identifiant invalide");
    }
  });
});

test("GET /api/tickets/:id : ticket inexistant", async () => {
  await withFixture(async ({ admin }) => {
    const response = await getTicketAs(admin, 2147483647);

    assert.equal(response.status, 404);
    assert.equal(response.body.error, "Ticket introuvable");
  });
});

test("GET /api/tickets/:id : connexion obligatoire", async () => {
  const response = await request(app).get("/api/tickets/1");

  assert.equal(response.status, 401);
});
