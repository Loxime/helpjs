import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import request from "supertest";

import { app } from "../../src/app.js";
import { prisma } from "../../src/db.js";
import { signToken } from "../../src/services/auth.service.js";
import {
  assignTicket,
  changeTicketStatus,
} from "../../src/services/tickets.service.js";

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

test("TECH consulte tous les tickets", async () => {
  await withFixture(async (data) => {
    const response = await getTickets(data.tech);

    assert.equal(response.status, 200);
    assert.deepEqual(
      sortedIds(response.body),
      [data.ownAssigned.id, data.ownUnassigned.id, data.otherAssigned.id, data.otherUnassigned.id]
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

test("GET /api/tickets/:id : TECH consulte un ticket non assigné", async () => {
  await withFixture(async ({ tech, ownUnassigned }) => {
    const response = await getTicketAs(tech, ownUnassigned.id);

    assert.equal(response.status, 200);
    assert.equal(response.body.id, ownUnassigned.id);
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

function patchAssignmentAs(user, ticketId, body, claimedRole = user.role) {
  const token = signToken({
    id: user.id,
    email: user.email,
    role: claimedRole,
  });

  return request(app)
    .patch(`/api/tickets/${ticketId}/assignment`)
    .set("Origin", "http://127.0.0.1:3000")
    .set("Cookie", `token=${token}`)
    .send(body);
}

test("TECH prend un ticket libre et le démarre atomiquement", async () => {
  await withFixture(async ({ tech, ownUnassigned }) => {
    const response = await patchAssignmentAs(
      tech, ownUnassigned.id, { technicianId: tech.id }
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.technicianId, tech.id);
    assert.equal(response.body.status, "EN_COURS");

    const ticket = await prisma.ticket.findUnique({
      where: { id: ownUnassigned.id },
    });
    assert.equal(ticket.technicianId, tech.id);
    assert.equal(ticket.status, "EN_COURS");

    const events = await prisma.ticketEvent.findMany({
      where: { ticketId: ownUnassigned.id },
      orderBy: { id: "asc" },
    });
    assert.deepEqual(events.map((event) => event.type), [
      "ASSIGNMENT_CHANGED", "STATUS_CHANGED",
    ]);
    assert.equal(events[0].actorId, tech.id);
    assert.equal(events[0].fromTechnicianId, null);
    assert.equal(events[0].toTechnicianId, tech.id);
    assert.equal(events[1].actorId, tech.id);
    assert.equal(events[1].fromStatus, "OUVERT");
    assert.equal(events[1].toStatus, "EN_COURS");

    const resolved = await patchStatusAs(
      tech, ownUnassigned.id, { status: "RESOLU" }
    );
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.status, "RESOLU");
  });
});

test("TECH ne peut voler ni reprendre un ticket déjà affecté", async () => {
  await withFixture(async ({ owner, tech, ownAssigned }) => {
    await prisma.user.update({
      where: { id: owner.id },
      data: { role: "TECH" },
    });
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { technicianId: owner.id },
    });

    const stolen = await patchAssignmentAs(
      tech, ownAssigned.id, { technicianId: tech.id }
    );
    assert.equal(stolen.status, 409);

    const repeated = await patchAssignmentAs(
      owner, ownAssigned.id, { technicianId: owner.id }
    );
    assert.equal(repeated.status, 409);

    const ticket = await prisma.ticket.findUnique({
      where: { id: ownAssigned.id },
    });
    assert.equal(ticket.technicianId, owner.id);
    assert.equal(ticket.status, "OUVERT");
    assert.equal(await prisma.ticketEvent.count({
      where: { ticketId: ownAssigned.id },
    }), 0);
  });
});

test("TECH ne peut prendre un ticket non ouvert", async () => {
  await withFixture(async ({ tech, ownUnassigned }) => {
    for (const status of ["EN_COURS", "RESOLU", "FERME"]) {
      await prisma.ticket.update({
        where: { id: ownUnassigned.id },
        data: { status },
      });

      const response = await patchAssignmentAs(
        tech, ownUnassigned.id, { technicianId: tech.id }
      );
      assert.equal(response.status, 409);
    }

    const ticket = await prisma.ticket.findUnique({
      where: { id: ownUnassigned.id },
    });
    assert.equal(ticket.technicianId, null);
    assert.equal(await prisma.ticketEvent.count({
      where: { ticketId: ownUnassigned.id },
    }), 0);
  });
});

test("TECH ne peut affecter autrui et USER ne peut prendre un ticket", async () => {
  await withFixture(async ({ owner, tech, ownUnassigned }) => {
    for (const technicianId of [owner.id, null]) {
      const response = await patchAssignmentAs(
        tech, ownUnassigned.id, { technicianId }, "ADMIN"
      );
      assert.equal(response.status, 403);
    }

    const user = await patchAssignmentAs(
      owner, ownUnassigned.id, { technicianId: tech.id }, "TECH"
    );
    assert.equal(user.status, 403);

    const ticket = await prisma.ticket.findUnique({
      where: { id: ownUnassigned.id },
    });
    assert.equal(ticket.technicianId, null);
    assert.equal(ticket.status, "OUVERT");
    assert.equal(await prisma.ticketEvent.count({
      where: { ticketId: ownUnassigned.id },
    }), 0);
  });
});

test("ADMIN attribue un ticket à un technicien actif", async () => {
  await withFixture(async ({ admin, tech, ownUnassigned }) => {
    const response = await patchAssignmentAs(
      admin, ownUnassigned.id, { technicianId: tech.id }
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.technicianId, tech.id);
    assert.equal(response.body.authorId, ownUnassigned.authorId);
    assert.equal(response.body.status, "OUVERT");

    const stored = await prisma.ticket.findUnique({
      where: { id: ownUnassigned.id },
    });

    assert.equal(stored.technicianId, tech.id);
  });
});

test("ADMIN réaffecte un ticket à un autre technicien", async () => {
  await withFixture(async ({ admin, tech, ownAssigned }) => {
    const replacement = await prisma.user.create({
      data: {
        email: `tech-${randomUUID()}@example.test`,
        passwordHash: "hash-fictif",
        role: "TECH",
      },
    });

    try {
      const response = await patchAssignmentAs(
        admin, ownAssigned.id, { technicianId: replacement.id }
      );

      assert.equal(response.status, 200);
      assert.equal(response.body.technicianId, replacement.id);
      assert.notEqual(response.body.technicianId, tech.id);
    } finally {
      await prisma.user.delete({ where: { id: replacement.id } });
    }
  });
});

test("ADMIN désaffecte un ticket", async () => {
  await withFixture(async ({ admin, ownAssigned }) => {
    const response = await patchAssignmentAs(
      admin, ownAssigned.id, { technicianId: null }
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.technicianId, null);
  });
});

test("USER ne peut pas modifier une affectation", async () => {
  await withFixture(async ({ owner, tech, ownUnassigned }) => {
    const response = await patchAssignmentAs(
      owner,
      ownUnassigned.id,
      { technicianId: tech.id },
      "ADMIN"
    );

    assert.equal(response.status, 403);

    const stored = await prisma.ticket.findUnique({
      where: { id: ownUnassigned.id },
    });

    assert.equal(stored.technicianId, null);
  });
});

test("Une affectation refuse les utilisateurs non éligibles", async () => {
  await withFixture(async ({ admin, owner, tech, ownUnassigned }) => {
    for (const technicianId of [owner.id, 2147483647]) {
      const response = await patchAssignmentAs(
        admin, ownUnassigned.id, { technicianId }
      );

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Technicien invalide");
    }

    await prisma.user.update({
      where: { id: tech.id },
      data: { disabledAt: new Date() },
    });

    const disabled = await patchAssignmentAs(
      admin, ownUnassigned.id, { technicianId: tech.id }
    );

    assert.equal(disabled.status, 400);

    await prisma.user.update({
      where: { id: tech.id },
      data: { disabledAt: null, anonymizedAt: new Date() },
    });

    const anonymized = await patchAssignmentAs(
      admin, ownUnassigned.id, { technicianId: tech.id }
    );

    assert.equal(anonymized.status, 400);
  });
});

test("Une affectation refuse les données invalides", async () => {
  await withFixture(async ({ admin, tech, ownUnassigned }) => {
    const invalidBodies = [
      {},
      { technicianId: 0 },
      { technicianId: "12" },
      { technicianId: 1.5 },
      { technicianId: 2147483648 },
      { technicianId: tech.id, status: "FERME" },
    ];

    for (const body of invalidBodies) {
      const response = await patchAssignmentAs(
        admin, ownUnassigned.id, body
      );

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Données invalides");
    }
  });
});

test("Une affectation refuse un ticket inexistant", async () => {
  await withFixture(async ({ admin, tech }) => {
    const response = await patchAssignmentAs(
      admin, 2147483647, { technicianId: tech.id }
    );

    assert.equal(response.status, 404);
    assert.equal(response.body.error, "Ticket introuvable");
  });
});

test("Une affectation refuse un identifiant de ticket invalide", async () => {
  await withFixture(async ({ admin, tech }) => {
    for (const id of ["abc", "0", "2147483648"]) {
      const response = await patchAssignmentAs(
        admin, id, { technicianId: tech.id }
      );

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Identifiant invalide");
    }
  });
});

test("Une affectation nécessite une connexion", async () => {
  const response = await request(app)
    .patch("/api/tickets/1/assignment")
    .set("Origin", "http://127.0.0.1:3000")
    .send({ technicianId: 1 });

  assert.equal(response.status, 401);
});

function patchStatusAs(user, ticketId, body, claimedRole = user.role) {
  const token = signToken({
    id: user.id,
    email: user.email,
    role: claimedRole,
  });

  return request(app)
    .patch(`/api/tickets/${ticketId}/status`)
    .set("Origin", "http://127.0.0.1:3000")
    .set("Cookie", `token=${token}`)
    .send(body);
}

test("TECH démarre puis résout un ticket assigné", async () => {
  await withFixture(async ({ tech, ownAssigned }) => {
    const started = await patchStatusAs(
      tech, ownAssigned.id, { status: "EN_COURS" }
    );

    assert.equal(started.status, 200);
    assert.equal(started.body.status, "EN_COURS");

    const resolved = await patchStatusAs(
      tech, ownAssigned.id, { status: "RESOLU" }
    );

    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.status, "RESOLU");

    const stored = await prisma.ticket.findUnique({
      where: { id: ownAssigned.id },
    });

    assert.equal(stored.status, "RESOLU");
  });
});

test("ADMIN peut faire progresser un ticket", async () => {
  await withFixture(async ({ admin, otherAssigned }) => {
    const started = await patchStatusAs(
      admin, otherAssigned.id, { status: "EN_COURS" }
    );

    assert.equal(started.status, 200);

    const resolved = await patchStatusAs(
      admin, otherAssigned.id, { status: "RESOLU" }
    );

    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.status, "RESOLU");
  });
});

test("USER ne peut pas fermer son ticket résolu", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "RESOLU" },
    });

    const response = await patchStatusAs(
      owner, ownAssigned.id, { status: "FERME" }
    );

    assert.equal(response.status, 403);
    const stored = await prisma.ticket.findUnique({ where: { id: ownAssigned.id } });
    assert.equal(stored.status, "RESOLU");
  });
});

test("USER peut rouvrir son ticket résolu", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "RESOLU" },
    });

    const response = await patchStatusAs(
      owner, ownAssigned.id, { status: "OUVERT" }
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.status, "OUVERT");
  });
});

test("USER ne peut démarrer un ticket avec un rôle JWT falsifié", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    const response = await patchStatusAs(
      owner,
      ownAssigned.id,
      { status: "EN_COURS" },
      "ADMIN"
    );

    assert.equal(response.status, 403);

    const stored = await prisma.ticket.findUnique({
      where: { id: ownAssigned.id },
    });

    assert.equal(stored.status, "OUVERT");
  });
});

test("TECH ne peut modifier le statut d'un ticket non assigné", async () => {
  await withFixture(async ({ tech, otherUnassigned }) => {
    const response = await patchStatusAs(
      tech, otherUnassigned.id, { status: "EN_COURS" }
    );

    assert.equal(response.status, 403);
    assert.equal(response.body.error, "Accès interdit");
  });
});

test("Un ticket non assigné ne peut passer EN_COURS", async () => {
  await withFixture(async ({ admin, ownUnassigned }) => {
    const response = await patchStatusAs(
      admin, ownUnassigned.id, { status: "EN_COURS" }
    );

    assert.equal(response.status, 409);
  });
});

test("Les transitions invalides sont refusées", async () => {
  await withFixture(async ({ admin, ownAssigned }) => {
    for (const status of ["OUVERT", "FERME"]) {
      const response = await patchStatusAs(
        admin, ownAssigned.id, { status }
      );

      assert.equal(response.status, 409);
    }

    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "FERME" },
    });

    const closed = await patchStatusAs(
      admin, ownAssigned.id, { status: "EN_COURS" }
    );

    assert.equal(closed.status, 409);
  });
});

test("Seul ADMIN peut fermer un ticket résolu", async () => {
  await withFixture(async ({ tech, admin, ownAssigned }) => {
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "RESOLU" },
    });

    const forbidden = await patchStatusAs(
      tech, ownAssigned.id, { status: "FERME" }
    );

    assert.equal(forbidden.status, 403);

    const forbiddenPatch = await patchTicketAs(
      tech, ownAssigned.id, { status: "FERME" }
    );

    assert.equal(forbiddenPatch.status, 403);

    const allowed = await patchStatusAs(
      admin, ownAssigned.id, { status: "FERME" }
    );

    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.status, "FERME");

    const events = await prisma.ticketEvent.findMany({
      where: { ticketId: ownAssigned.id },
    });

    assert.equal(events.length, 1);
    assert.equal(events[0].actorId, admin.id);
    assert.equal(events[0].toStatus, "FERME");
  });
});

test("TECH résout directement un ticket ouvert", async () => {
  await withFixture(async ({ tech, ownAssigned }) => {
    const response = await patchStatusAs(
      tech, ownAssigned.id, { status: "RESOLU" }
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.status, "RESOLU");

    const events = await prisma.ticketEvent.findMany({
      where: { ticketId: ownAssigned.id },
    });

    assert.equal(events.length, 1);
    assert.equal(events[0].fromStatus, "OUVERT");
    assert.equal(events[0].toStatus, "RESOLU");
  });
});

test("TECH peut revenir en arrière et reprendre un ticket", async () => {
  await withFixture(async ({ tech, ownAssigned }) => {
    for (const status of [
      "EN_COURS",
      "OUVERT",
      "RESOLU",
      "EN_COURS",
    ]) {
      const response = await patchStatusAs(
        tech, ownAssigned.id, { status }
      );

      assert.equal(response.status, 200);
      assert.equal(response.body.status, status);
    }

    const events = await prisma.ticketEvent.findMany({
      where: { ticketId: ownAssigned.id },
      orderBy: { id: "asc" },
    });

    assert.deepEqual(
      events.map(event => event.toStatus),
      ["EN_COURS", "OUVERT", "RESOLU", "EN_COURS"]
    );
  });
});

test("ADMIN ne résout pas un ticket non assigné", async () => {
  await withFixture(async ({ admin, ownUnassigned }) => {
    const response = await patchStatusAs(
      admin, ownUnassigned.id, { status: "RESOLU" }
    );

    assert.equal(response.status, 409);

    const events = await prisma.ticketEvent.count({
      where: { ticketId: ownUnassigned.id },
    });

    assert.equal(events, 0);
  });
});

test("Le changement de statut valide les données et l'identifiant", async () => {
  await withFixture(async ({ admin, ownAssigned }) => {
    const invalidBodies = [
      {},
      { status: "INVALIDE" },
      { status: null },
      { status: 123 },
      { status: "EN_COURS", technicianId: 1 },
    ];

    for (const body of invalidBodies) {
      const response = await patchStatusAs(
        admin, ownAssigned.id, body
      );

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Données invalides");
    }

    for (const id of ["abc", "0", "2147483648"]) {
      const response = await patchStatusAs(
        admin, id, { status: "EN_COURS" }
      );

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Identifiant invalide");
    }
  });
});

test("Le changement de statut protège les tickets inexistants et l'accès", async () => {
  await withFixture(async ({ admin }) => {
    const missing = await patchStatusAs(
      admin, 2147483647, { status: "EN_COURS" }
    );

    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, "Ticket introuvable");

    const anonymous = await request(app)
      .patch("/api/tickets/1/status")
      .set("Origin", "http://127.0.0.1:3000")
      .send({ status: "EN_COURS" });

    assert.equal(anonymous.status, 401);
  });
});

function getCommentsAs(user, ticketId) {
  const token = signToken(user);

  return request(app)
    .get(`/api/tickets/${ticketId}/comments`)
    .set("Cookie", `token=${token}`);
}

function postCommentAs(user, ticketId, body) {
  const token = signToken(user);

  return request(app)
    .post(`/api/tickets/${ticketId}/comments`)
    .set("Origin", "http://127.0.0.1:3000")
    .set("Cookie", `token=${token}`)
    .send(body);
}

test("Les commentaires sont consultables dans l'ordre chronologique", async () => {
  await withFixture(async ({ owner, tech, ownAssigned }) => {
    const first = await prisma.comment.create({
      data: {
        content: "Premier message",
        ticketId: ownAssigned.id,
        authorId: owner.id,
      },
    });

    const second = await prisma.comment.create({
      data: {
        content: "Réponse du technicien",
        ticketId: ownAssigned.id,
        authorId: tech.id,
      },
    });

    const response = await getCommentsAs(owner, ownAssigned.id);

    assert.equal(response.status, 200);
    assert.deepEqual(
      response.body.map((comment) => comment.id),
      [first.id, second.id]
    );
    assert.equal(response.body[1].authorId, tech.id);
    assert.equal("passwordHash" in response.body[0], false);
  });
});


test("Commentaires : e-mail actif et anonymisation", async () => {
  await withFixture(async ({ owner, tech, ownAssigned }) => {
    const activeComment = await prisma.comment.create({
      data: {
        ticketId: ownAssigned.id,
        authorId: owner.id,
        content: "Commentaire utilisateur",
      },
    });

    const oldComment = await prisma.comment.create({
      data: {
        ticketId: ownAssigned.id,
        authorId: tech.id,
        content: "Commentaire technicien",
      },
    });

    const created = await postCommentAs(owner, ownAssigned.id, {
      content: "Nouveau commentaire",
    });

    assert.equal(created.status, 201);
    assert.equal(created.body.authorEmail, owner.email);
    assert.equal("author" in created.body, false);
    assert.equal("passwordHash" in created.body, false);

    const initial = await getCommentsAs(owner, ownAssigned.id);

    assert.equal(initial.status, 200);
    assert.equal(
      initial.body.find(c => c.id === activeComment.id).authorEmail,
      owner.email
    );
    assert.equal(
      initial.body.find(c => c.id === oldComment.id).authorEmail,
      tech.email
    );

    await prisma.user.update({
      where: { id: tech.id },
      data: { anonymizedAt: new Date() },
    });

    const updated = await getCommentsAs(owner, ownAssigned.id);

    assert.equal(updated.status, 200);
    assert.equal(
      updated.body.find(c => c.id === oldComment.id).authorEmail,
      null
    );

    assert.equal(JSON.stringify(updated.body).includes(tech.email), false);

    const page = await request(app)
      .get(`/tickets/${ownAssigned.id}`)
      .set("Cookie", `token=${signToken(owner)}`);

    assert.equal(page.status, 200);
    assert.ok(page.text.includes(`Auteur : ${owner.email}`));
    assert.ok(page.text.includes("Auteur : Compte supprimé"));
    assert.equal(page.text.includes(tech.email), false);
  });
});

test("Commentaires : l'e-mail affiché est échappé en HTML", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    const email = "test+<img src=x onerror=alert(1)>@example.test";

    await prisma.user.update({
      where: { id: owner.id },
      data: { email },
    });

    await prisma.comment.create({
      data: {
        ticketId: ownAssigned.id,
        authorId: owner.id,
        content: "Message de vérification",
      },
    });

    const response = await request(app)
      .get(`/tickets/${ownAssigned.id}`)
      .set("Cookie", `token=${signToken(owner)}`);

    assert.equal(response.status, 200);
    assert.ok(
      response.text.includes(
        "Auteur : test+&lt;img src=x onerror=alert(1)&gt;@example.test"
      )
    );
    assert.equal(response.text.includes(email), false);
  });
});

test("USER peut commenter son ticket", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    const response = await postCommentAs(owner, ownAssigned.id, {
      content: "  Le problème est toujours présent.  ",
    });

    assert.equal(response.status, 201);
    assert.equal(response.body.content, "Le problème est toujours présent.");
    assert.equal(response.body.authorId, owner.id);
    assert.equal(response.body.ticketId, ownAssigned.id);

    const stored = await prisma.comment.findUnique({
      where: { id: response.body.id },
    });

    assert.ok(stored);
    assert.equal(stored.content, response.body.content);
  });
});

test("TECH assigné et ADMIN peuvent commenter", async () => {
  await withFixture(async ({ tech, admin, ownAssigned, otherUnassigned }) => {
    const cases = [
      { user: tech, ticket: ownAssigned },
      { user: admin, ticket: otherUnassigned },
    ];

    for (const { user, ticket } of cases) {
      const response = await postCommentAs(user, ticket.id, {
        content: "Intervention enregistrée",
      });

      assert.equal(response.status, 201);
      assert.equal(response.body.authorId, user.id);
    }
  });
});

test("Un utilisateur ne voit pas les commentaires d'autrui, TECH les voit", async () => {
  await withFixture(async ({ owner, tech, ownUnassigned, otherUnassigned }) => {
    const userCookie = `token=${signToken(owner)}`;
    const techCookie = `token=${signToken(tech)}`;

    const blockedRead = await request(app)
      .get(`/api/tickets/${otherUnassigned.id}/comments`)
      .set("Cookie", userCookie);
    const blockedPost = await request(app)
      .post(`/api/tickets/${otherUnassigned.id}/comments`)
      .set("Cookie", userCookie)
      .set("Sec-Fetch-Site", "same-origin")
      .send({ content: "Tentative interdite" });
    const techRead = await request(app)
      .get(`/api/tickets/${ownUnassigned.id}/comments`)
      .set("Cookie", techCookie);
    const techPost = await request(app)
      .post(`/api/tickets/${ownUnassigned.id}/comments`)
      .set("Cookie", techCookie)
      .set("Sec-Fetch-Site", "same-origin")
      .send({ content: "Réponse du technicien" });

    assert.equal(blockedRead.status, 404);
    assert.equal(blockedPost.status, 404);
    assert.equal(techRead.status, 200);
    assert.equal(techPost.status, 201);
  });
});

test("Un ticket fermé ne peut plus recevoir de commentaires", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "FERME" },
    });

    const response = await postCommentAs(owner, ownAssigned.id, {
      content: "Nouveau commentaire",
    });

    assert.equal(response.status, 409);

    const list = await getCommentsAs(owner, ownAssigned.id);
    assert.equal(list.status, 200);
  });
});

test("La création d'un commentaire refuse les données invalides", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    const invalidBodies = [
      {},
      { content: "" },
      { content: "   " },
      { content: "x".repeat(2001) },
      { content: 123 },
      { content: "Message", authorId: -1 },
    ];

    for (const body of invalidBodies) {
      const response = await postCommentAs(owner, ownAssigned.id, body);

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Données invalides");
    }
  });
});

test("Les commentaires valident l'identifiant du ticket", async () => {
  await withFixture(async ({ admin }) => {
    for (const id of ["abc", "0", "2147483648"]) {
      const list = await getCommentsAs(admin, id);
      const created = await postCommentAs(admin, id, {
        content: "Message valide",
      });

      assert.equal(list.status, 400);
      assert.equal(created.status, 400);
    }

    const missing = await getCommentsAs(admin, 2147483647);

    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, "Ticket introuvable");
  });
});

test("Les commentaires nécessitent une authentification", async () => {
  const list = await request(app).get("/api/tickets/1/comments");

  const created = await request(app)
    .post("/api/tickets/1/comments")
    .set("Origin", "http://127.0.0.1:3000")
    .send({ content: "Message valide" });

  assert.equal(list.status, 401);
  assert.equal(created.status, 401);
});

test("Historique : chaque transition conserve ses deux statuts", async () => {
  await withFixture(async ({ tech, ownAssigned }) => {
    for (const status of ["EN_COURS", "RESOLU"]) {
      const response = await patchStatusAs(
        tech, ownAssigned.id, { status }
      );
      assert.equal(response.status, 200);
    }

    const events = await prisma.ticketEvent.findMany({
      where: { ticketId: ownAssigned.id },
      orderBy: { id: "asc" },
    });

    assert.deepEqual(
      events.map(({ type, actorId, fromStatus, toStatus }) => ({
        type, actorId, fromStatus, toStatus,
      })),
      [
        {
          type: "STATUS_CHANGED",
          actorId: tech.id,
          fromStatus: "OUVERT",
          toStatus: "EN_COURS",
        },
        {
          type: "STATUS_CHANGED",
          actorId: tech.id,
          fromStatus: "EN_COURS",
          toStatus: "RESOLU",
        },
      ]
    );

    assert.ok(events.every((event) => event.createdAt instanceof Date));
  });
});

test("Historique : attribution, réaffectation et désaffectation", async () => {
  await withFixture(async ({ admin, tech, ownUnassigned }) => {
    const replacement = await prisma.user.create({
      data: {
        email: `history-tech-${randomUUID()}@example.test`,
        passwordHash: "hash-fictif",
        role: "TECH",
      },
    });

    try {
      for (const technicianId of [tech.id, replacement.id, null]) {
        const response = await patchAssignmentAs(
          admin, ownUnassigned.id, { technicianId }
        );

        assert.equal(response.status, 200);
      }

      const events = await prisma.ticketEvent.findMany({
        where: { ticketId: ownUnassigned.id },
        orderBy: { id: "asc" },
      });

      assert.deepEqual(
        events.map((event) => ({
          type: event.type,
          actorId: event.actorId,
          from: event.fromTechnicianId,
          to: event.toTechnicianId,
        })),
        [
          {
            type: "ASSIGNMENT_CHANGED",
            actorId: admin.id,
            from: null,
            to: tech.id,
          },
          {
            type: "ASSIGNMENT_CHANGED",
            actorId: admin.id,
            from: tech.id,
            to: replacement.id,
          },
          {
            type: "ASSIGNMENT_CHANGED",
            actorId: admin.id,
            from: replacement.id,
            to: null,
          },
        ]
      );
    } finally {
      await prisma.user.delete({ where: { id: replacement.id } });
    }
  });
});

test("Historique : répéter une affectation ne crée pas de doublon", async () => {
  await withFixture(async ({ admin, tech, ownUnassigned }) => {
    for (let i = 0; i < 2; i++) {
      const response = await patchAssignmentAs(
        admin, ownUnassigned.id, { technicianId: tech.id }
      );

      assert.equal(response.status, 200);
    }

    const count = await prisma.ticketEvent.count({
      where: { ticketId: ownUnassigned.id },
    });

    assert.equal(count, 1);
  });
});

test("Historique : une action refusée ne produit aucun événement", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    const assignment = await patchAssignmentAs(
      owner, ownAssigned.id, { technicianId: null }
    );

    const status = await patchStatusAs(
      owner, ownAssigned.id, { status: "EN_COURS" }
    );

    assert.equal(assignment.status, 403);
    assert.equal(status.status, 403);

    const count = await prisma.ticketEvent.count({
      where: { ticketId: ownAssigned.id },
    });

    assert.equal(count, 0);
  });
});

test("Historique : une erreur d'écriture annule les changements", async () => {
  await withFixture(async ({ tech, ownAssigned, ownUnassigned }) => {
    const invalidActor = { id: 2147483647, role: "ADMIN" };

    await assert.rejects(
      changeTicketStatus(invalidActor, ownAssigned.id, "EN_COURS")
    );

    await assert.rejects(
      assignTicket(invalidActor, ownUnassigned.id, tech.id)
    );

    const [statusTicket, assignmentTicket, eventCount] = await Promise.all([
      prisma.ticket.findUnique({ where: { id: ownAssigned.id } }),
      prisma.ticket.findUnique({ where: { id: ownUnassigned.id } }),
      prisma.ticketEvent.count({
        where: {
          ticketId: { in: [ownAssigned.id, ownUnassigned.id] },
        },
      }),
    ]);

    assert.equal(statusTicket.status, "OUVERT");
    assert.equal(assignmentTicket.technicianId, null);
    assert.equal(eventCount, 0);
  });
});

function getHistoryAs(user, ticketId, query = {}, claimedRole = user.role) {
  const token = signToken({
    id: user.id,
    email: user.email,
    role: claimedRole,
  });

  return request(app)
    .get(`/api/tickets/${ticketId}/history`)
    .set("Cookie", `token=${token}`)
    .query(query);
}

test("Historique API : restitue les interventions chronologiquement", async () => {
  await withFixture(async ({ owner, tech, admin, ownUnassigned }) => {
    const assigned = await patchAssignmentAs(
      admin, ownUnassigned.id, { technicianId: tech.id }
    );
    assert.equal(assigned.status, 200);

    for (const status of ["EN_COURS", "RESOLU"]) {
      const changed = await patchStatusAs(
        tech, ownUnassigned.id, { status }
      );
      assert.equal(changed.status, 200);
    }

    const response = await getHistoryAs(owner, ownUnassigned.id);

    assert.equal(response.status, 200);
    assert.equal(response.body.nextCursor, null);
    assert.deepEqual(
      response.body.items.map((event) => event.type),
      ["ASSIGNMENT_CHANGED", "STATUS_CHANGED", "STATUS_CHANGED"]
    );

    assert.equal(response.body.items[0].actorId, admin.id);
    assert.equal(response.body.items[0].fromTechnicianId, null);
    assert.equal(response.body.items[0].toTechnicianId, tech.id);
    assert.equal(response.body.items[1].fromStatus, "OUVERT");
    assert.equal(response.body.items[1].toStatus, "EN_COURS");
    assert.equal(response.body.items[2].toStatus, "RESOLU");

    assert.ok(response.body.items.every(
      (event) => event.ticketId === ownUnassigned.id
        && !("passwordHash" in event)
    ));
  });
});

test("Historique API : TECH assigné et ADMIN peuvent consulter", async () => {
  await withFixture(async ({ tech, admin, ownAssigned }) => {
    const changed = await patchStatusAs(
      admin, ownAssigned.id, { status: "EN_COURS" }
    );
    assert.equal(changed.status, 200);

    for (const user of [tech, admin]) {
      const response = await getHistoryAs(user, ownAssigned.id);
      assert.equal(response.status, 200);
      assert.equal(response.body.items.length, 1);
    }
  });
});

test("Historique API : pagination sans doublon", async () => {
  await withFixture(async ({ admin, tech, ownUnassigned }) => {
    for (const technicianId of [
      tech.id, null, tech.id, null, tech.id,
    ]) {
      const updated = await patchAssignmentAs(
        admin, ownUnassigned.id, { technicianId }
      );
      assert.equal(updated.status, 200);
    }

    const ids = [];
    let cursor = null;

    for (const expectedCount of [2, 2, 1]) {
      const response = await getHistoryAs(
        admin,
        ownUnassigned.id,
        cursor === null ? { limit: "2" } : { limit: "2", cursor }
      );

      assert.equal(response.status, 200);
      assert.equal(response.body.items.length, expectedCount);

      ids.push(...response.body.items.map((event) => event.id));
      cursor = response.body.nextCursor;
    }

    assert.equal(cursor, null);
    assert.equal(new Set(ids).size, 5);
    assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
  });
});

test("Historique API : un ticket sans événement retourne une liste vide", async () => {
  await withFixture(async ({ owner, ownUnassigned }) => {
    const response = await getHistoryAs(owner, ownUnassigned.id);

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
      items: [],
      nextCursor: null,
    });
  });
});

test("Historique API : USER ne lit pas l'historique d'autrui, TECH le lit", async () => {
  await withFixture(async ({ owner, tech, ownUnassigned, otherUnassigned }) => {
    const userCookie = `token=${signToken(owner)}`;
    const techCookie = `token=${signToken(tech)}`;

    const denied = await request(app)
      .get(`/api/tickets/${otherUnassigned.id}/history`)
      .set("Cookie", userCookie);
    const allowed = await request(app)
      .get(`/api/tickets/${ownUnassigned.id}/history`)
      .set("Cookie", techCookie);

    assert.equal(denied.status, 404);
    assert.equal(allowed.status, 200);
    assert.ok(Array.isArray(allowed.body.items));
  });
});

test("Historique API : un ancien technicien conserve la lecture sans pouvoir modifier", async () => {
  await withFixture(async ({ owner, tech, ownAssigned }) => {
    await prisma.user.update({
      where: { id: owner.id },
      data: { role: "TECH" },
    });
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { technicianId: owner.id },
    });

    const cookie = `token=${signToken(tech)}`;
    const history = await request(app)
      .get(`/api/tickets/${ownAssigned.id}/history`)
      .set("Cookie", cookie);
    const update = await request(app)
      .patch(`/api/tickets/${ownAssigned.id}/status`)
      .set("Cookie", cookie)
      .set("Sec-Fetch-Site", "same-origin")
      .send({ status: "EN_COURS" });

    assert.equal(history.status, 200);
    assert.ok(Array.isArray(history.body.items));
    assert.equal(update.status, 403);
  });
});

test("Historique API : valide les identifiants et la pagination", async () => {
  await withFixture(async ({ admin, ownAssigned }) => {
    for (const id of ["abc", "0", "2147483648"]) {
      const response = await getHistoryAs(admin, id);
      assert.equal(response.status, 400);
    }

    for (const query of [
      { limit: "0" },
      { limit: "101" },
      { limit: "abc" },
      { cursor: "0" },
      { cursor: "2147483648" },
      { cursor: "abc" },
    ]) {
      const response = await getHistoryAs(
        admin, ownAssigned.id, query
      );
      assert.equal(response.status, 400);
    }
  });
});

test("Historique API : authentification obligatoire", async () => {
  const response = await request(app).get("/api/tickets/1/history");

  assert.equal(response.status, 401);
});

test("TECH lit mais ne modifie pas le ticket attribué à un collègue", async () => {
  await withFixture(async ({ owner, tech, otherAssigned }) => {
    await prisma.user.update({
      where: { id: owner.id },
      data: { role: "TECH" },
    });
    await prisma.ticket.update({
      where: { id: otherAssigned.id },
      data: { technicianId: owner.id },
    });

    const before = await prisma.ticket.findUnique({
      where: { id: otherAssigned.id },
    });
    const read = await getTicketAs(tech, otherAssigned.id);
    const update = await patchStatusAs(
      tech, otherAssigned.id, { status: "EN_COURS" }
    );
    const after = await prisma.ticket.findUnique({
      where: { id: otherAssigned.id },
    });

    assert.equal(read.status, 200);
    assert.equal(update.status, 403);
    assert.equal(update.body.error, "Accès interdit");
    assert.equal(after.status, before.status);
  });
});

test("L'auteur rouvre un ticket résolu vers OUVERT avec historique", async () => {
  await withFixture(async ({ owner, tech, ownAssigned, ownUnassigned }) => {
    for (const ticket of [ownAssigned, ownUnassigned]) {
      await prisma.ticket.update({
        where: { id: ticket.id },
        data: { status: "RESOLU" },
      });

      const response = await patchStatusAs(
        owner,
        ticket.id,
        { status: "OUVERT" }
      );

      assert.equal(response.status, 200);
      assert.equal(response.body.status, "OUVERT");
      assert.equal(
        response.body.technicianId,
        ticket.id === ownAssigned.id ? tech.id : null
      );

      const events = await prisma.ticketEvent.findMany({
        where: { ticketId: ticket.id },
      });

      assert.equal(events.length, 1);
      assert.equal(events[0].type, "STATUS_CHANGED");
      assert.equal(events[0].actorId, owner.id);
      assert.equal(events[0].fromStatus, "RESOLU");
      assert.equal(events[0].toStatus, "OUVERT");
    }
  });
});

test("Seul l'auteur peut rouvrir un ticket résolu", async () => {
  await withFixture(async ({ owner, tech, admin, ownAssigned }) => {
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "RESOLU" },
    });

    for (const actor of [tech, admin]) {
      const response = await patchStatusAs(
        actor,
        ownAssigned.id,
        { status: "OUVERT" }
      );

      assert.equal(response.status, 403);
    }

    const forbidden = await patchStatusAs(
      owner,
      ownAssigned.id,
      { status: "EN_COURS" }
    );

    assert.equal(forbidden.status, 403);

    const stored = await prisma.ticket.findUnique({
      where: { id: ownAssigned.id },
    });

    assert.equal(stored.status, "RESOLU");
    assert.equal(
      await prisma.ticketEvent.count({
        where: { ticketId: ownAssigned.id },
      }),
      0
    );
  });
});

test("Un auteur devenu TECH peut rouvrir son propre ticket", async () => {
  await withFixture(async ({ owner, tech, ownAssigned }) => {
    await prisma.user.update({
      where: { id: owner.id },
      data: { role: "TECH" },
    });

    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "RESOLU" },
    });

    const response = await patchStatusAs(
      owner,
      ownAssigned.id,
      { status: "OUVERT" }
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.status, "OUVERT");
    assert.equal(response.body.technicianId, tech.id);
  });
});

async function configureTicketSorting(ticket, priority, createdAt) {
  await prisma.ticket.update({
    where: { id: ticket.id },
    data: {
      priority,
      createdAt: new Date(createdAt),
    },
  });
}

test("TECH affiche les tickets non assignés avant les tickets assignés", async () => {
  await withFixture(async ({
    tech,
    ownAssigned,
    ownUnassigned,
    otherAssigned,
    otherUnassigned,
  }) => {
    await configureTicketSorting(
      ownAssigned, "HAUTE", "2026-11-28T10:00:00Z"
    );
    await configureTicketSorting(
      ownUnassigned, "NORMALE", "2026-11-26T10:00:00Z"
    );
    await configureTicketSorting(
      otherAssigned, "BASSE", "2026-11-29T10:00:00Z"
    );
    await configureTicketSorting(
      otherUnassigned, "HAUTE", "2026-11-20T10:00:00Z"
    );

    const response = await getTickets(tech);

    assert.equal(response.status, 200);
    assert.deepEqual(
      response.body.map((ticket) => ticket.id),
      [
        otherUnassigned.id,
        ownUnassigned.id,
        ownAssigned.id,
        otherAssigned.id,
      ]
    );
  });
});

test("TECH départage les priorités égales par date décroissante", async () => {
  await withFixture(async ({
    tech,
    ownAssigned,
    ownUnassigned,
    otherAssigned,
    otherUnassigned,
  }) => {
    await configureTicketSorting(
      ownUnassigned, "HAUTE", "2026-11-20T10:00:00Z"
    );
    await configureTicketSorting(
      otherUnassigned, "HAUTE", "2026-11-23T10:00:00Z"
    );
    await configureTicketSorting(
      ownAssigned, "NORMALE", "2026-11-24T10:00:00Z"
    );
    await configureTicketSorting(
      otherAssigned, "NORMALE", "2026-11-21T10:00:00Z"
    );

    const response = await getTickets(tech);

    assert.equal(response.status, 200);
    assert.deepEqual(
      response.body.map((ticket) => ticket.id),
      [
        otherUnassigned.id,
        ownUnassigned.id,
        ownAssigned.id,
        otherAssigned.id,
      ]
    );
  });
});

test("USER conserve le tri par date et ADMIN le tri métier", async () => {
  await withFixture(async ({
    owner,
    admin,
    ownAssigned,
    ownUnassigned,
    otherAssigned,
    otherUnassigned,
  }) => {
    await configureTicketSorting(
      ownAssigned, "BASSE", "2026-11-20T10:00:00Z"
    );
    await configureTicketSorting(
      ownUnassigned, "HAUTE", "2026-11-22T10:00:00Z"
    );
    await configureTicketSorting(
      otherAssigned, "BASSE", "2026-11-23T10:00:00Z"
    );
    await configureTicketSorting(
      otherUnassigned, "HAUTE", "2026-11-19T10:00:00Z"
    );

    const userResponse = await getTickets(owner);
    const adminResponse = await getTickets(admin);

    assert.equal(userResponse.status, 200);
    assert.equal(adminResponse.status, 200);

    assert.deepEqual(
      userResponse.body.map((ticket) => ticket.id),
      [ownUnassigned.id, ownAssigned.id]
    );

    assert.deepEqual(
      adminResponse.body.map((ticket) => ticket.id),
      [
        ownUnassigned.id,
        otherUnassigned.id,
        otherAssigned.id,
        ownAssigned.id,
      ]
    );
  });
});

test("GET /api/tickets filtre les tickets de USER sans divulguer ceux d'autrui", async () => {
  await withFixture(async ({
    owner,
    ownAssigned,
    ownUnassigned,
    otherAssigned,
  }) => {
    await prisma.ticket.updateMany({
      where: {
        id: { in: [ownAssigned.id, otherAssigned.id] },
      },
      data: { status: "RESOLU" },
    });

    const resolved = await getTickets(owner)
      .query({ status: "RESOLU" });

    assert.equal(resolved.status, 200);
    assert.deepEqual(
      resolved.body.map((ticket) => ticket.id),
      [ownAssigned.id]
    );

    const opened = await getTickets(owner)
      .query({ status: "OUVERT" });

    assert.equal(opened.status, 200);
    assert.deepEqual(
      opened.body.map((ticket) => ticket.id),
      [ownUnassigned.id]
    );

    const empty = await getTickets(owner)
      .query({ status: "FERME" });

    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body, []);
  });
});

test("GET /api/tickets filtre les tickets pour TECH et ADMIN", async () => {
  await withFixture(async ({
    tech,
    admin,
    ownAssigned,
    otherAssigned,
    otherUnassigned,
  }) => {
    await prisma.ticket.updateMany({
      where: {
        id: { in: [ownAssigned.id, otherAssigned.id] },
      },
      data: { status: "RESOLU" },
    });

    await prisma.ticket.update({
      where: { id: otherUnassigned.id },
      data: { status: "FERME" },
    });

    const technician = await getTickets(tech)
      .query({ status: "RESOLU" });

    assert.equal(technician.status, 200);
    assert.deepEqual(
      sortedIds(technician.body),
      [ownAssigned.id, otherAssigned.id].sort((a, b) => a - b)
    );

    const administrator = await getTickets(admin)
      .query({ status: "FERME" });

    assert.equal(administrator.status, 200);
    assert.deepEqual(
      administrator.body.map((ticket) => ticket.id),
      [otherUnassigned.id]
    );
  });
});

test("GET /api/tickets accepte les quatre statuts du référentiel", async () => {
  await withFixture(async ({ tech, ownAssigned }) => {
    for (const status of ["OUVERT", "EN_COURS", "RESOLU", "FERME"]) {
      await prisma.ticket.update({
        where: { id: ownAssigned.id },
        data: { status },
      });

      const response = await getTickets(tech).query({ status });

      assert.equal(response.status, 200);
      assert.ok(
        response.body.some((ticket) => ticket.id === ownAssigned.id)
      );
      assert.ok(
        response.body.every((ticket) => ticket.status === status)
      );
    }
  });
});

test("GET /api/tickets refuse les filtres invalides", async () => {
  await withFixture(async ({ tech }) => {
    const invalidQueries = [
      { status: "INVALIDE" },
      { status: "ouvert" },
      { status: "" },
      { status: ["OUVERT", "FERME"] },
      { unexpected: "value" },
    ];

    for (const query of invalidQueries) {
      const response = await getTickets(tech).query(query);

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Filtre invalide");
    }
  });
});

test("La liste des tickets contient le nombre de commentaires", async () => {
  await withFixture(async ({
    owner,
    other,
    tech,
    admin,
    ownAssigned,
    ownUnassigned,
    otherUnassigned,
  }) => {
    await prisma.comment.createMany({
      data: [
        {
          ticketId: ownAssigned.id,
          authorId: owner.id,
          content: "Premier commentaire",
        },
        {
          ticketId: ownAssigned.id,
          authorId: tech.id,
          content: "Deuxième commentaire",
        },
        {
          ticketId: otherUnassigned.id,
          authorId: other.id,
          content: "Troisième commentaire",
        },
      ],
    });

    const response = await getTickets(admin);

    assert.equal(response.status, 200);

    const tickets = new Map(
      response.body.map((ticket) => [ticket.id, ticket])
    );

    assert.equal(tickets.get(ownAssigned.id).commentCount, 2);
    assert.equal(tickets.get(ownUnassigned.id).commentCount, 0);
    assert.equal(tickets.get(otherUnassigned.id).commentCount, 1);

    assert.ok(
      response.body.every(
        (ticket) =>
          Number.isInteger(ticket.commentCount) &&
          ticket.commentCount >= 0 &&
          !("_count" in ticket)
      )
    );
  });
});

test("Le compteur respecte les permissions et le filtre par statut", async () => {
  await withFixture(async ({
    owner,
    other,
    ownAssigned,
    otherAssigned,
  }) => {
    await prisma.ticket.updateMany({
      where: {
        id: { in: [ownAssigned.id, otherAssigned.id] },
      },
      data: { status: "RESOLU" },
    });

    await prisma.comment.createMany({
      data: [
        {
          ticketId: ownAssigned.id,
          authorId: owner.id,
          content: "Commentaire autorisé",
        },
        {
          ticketId: otherAssigned.id,
          authorId: other.id,
          content: "Commentaire non accessible",
        },
      ],
    });

    const response = await getTickets(owner)
      .query({ status: "RESOLU" });

    assert.equal(response.status, 200);
    assert.deepEqual(
      response.body.map((ticket) => ticket.id),
      [ownAssigned.id]
    );
    assert.equal(response.body[0].commentCount, 1);
  });
});

test("Le tableau de bord affiche le compteur de commentaires", async () => {
  await withFixture(async ({
    owner,
    tech,
    ownAssigned,
    ownUnassigned,
  }) => {
    await prisma.comment.createMany({
      data: [
        {
          ticketId: ownAssigned.id,
          authorId: owner.id,
          content: "Commentaire 1",
        },
        {
          ticketId: ownAssigned.id,
          authorId: tech.id,
          content: "Commentaire 2",
        },
      ],
    });

    const token = signToken({
      id: owner.id,
      email: owner.email,
      role: owner.role,
    });

    const response = await request(app)
      .get("/tickets")
      .set("Cookie", `token=${token}`);

    assert.equal(response.status, 200);
    assert.match(response.text, /<th scope="col">Commentaires<\/th>/);

    const rows = response.text.split("<tr>");

    const assignedRow = rows.find((row) =>
      row.includes(`href="/tickets/${ownAssigned.id}"`)
    );

    const unassignedRow = rows.find((row) =>
      row.includes(`href="/tickets/${ownUnassigned.id}"`)
    );

    assert.ok(assignedRow);
    assert.ok(unassignedRow);

    assert.match(assignedRow, /<td>\s*2\s*<\/td>/);
    assert.match(unassignedRow, /<td>\s*0\s*<\/td>/);
  });
});

function patchTicketAs(user, ticketId, body) {
  const call = request(app)
    .patch(`/api/tickets/${ticketId}`)
    .set("Sec-Fetch-Site", "same-origin")
    .send(body);

  return user
    ? call.set("Cookie", `token=${signToken(user)}`)
    : call;
}

test("Contrat API : GET détail inclut les commentaires", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    const first = await prisma.comment.create({
      data: {
        ticketId: ownAssigned.id,
        authorId: owner.id,
        content: "Premier commentaire",
      },
    });

    const second = await prisma.comment.create({
      data: {
        ticketId: ownAssigned.id,
        authorId: owner.id,
        content: "Deuxième commentaire",
      },
    });

    const response = await getTicketAs(owner, ownAssigned.id);

    assert.equal(response.status, 200);
    assert.equal(response.body.id, ownAssigned.id);
    assert.ok(Array.isArray(response.body.comments));
    assert.deepEqual(
      response.body.comments.map((comment) => comment.id),
      [first.id, second.id]
    );
    assert.equal(response.body.comments[0].content, "Premier commentaire");
    assert.equal("passwordHash" in response.body, false);
  });
});

test("Contrat API : PATCH permet au TECH de prendre un ticket", async () => {
  await withFixture(async ({ tech, ownUnassigned }) => {
    const response = await patchTicketAs(
      tech,
      ownUnassigned.id,
      { technicianId: tech.id }
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.technicianId, tech.id);
    assert.equal(response.body.status, "EN_COURS");

    const stored = await prisma.ticket.findUnique({
      where: { id: ownUnassigned.id },
    });

    assert.equal(stored.status, "EN_COURS");
  });
});

test("Contrat API : PATCH permet une affectation ADMIN", async () => {
  await withFixture(async ({ admin, tech, ownUnassigned }) => {
    const response = await patchTicketAs(
      admin,
      ownUnassigned.id,
      { technicianId: tech.id }
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.technicianId, tech.id);
    assert.equal(response.body.status, "OUVERT");
  });
});

test("Contrat API : PATCH permet un changement de statut", async () => {
  await withFixture(async ({ tech, ownAssigned }) => {
    const response = await patchTicketAs(
      tech,
      ownAssigned.id,
      { status: "EN_COURS" }
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.status, "EN_COURS");

    const stored = await prisma.ticket.findUnique({
      where: { id: ownAssigned.id },
    });

    assert.equal(stored.status, "EN_COURS");
  });
});

test("Contrat API : PATCH protège les permissions USER", async () => {
  await withFixture(async ({ owner, tech, ownAssigned }) => {
    const assignment = await patchTicketAs(
      owner,
      ownAssigned.id,
      { technicianId: tech.id }
    );

    const status = await patchTicketAs(
      owner,
      ownAssigned.id,
      { status: "EN_COURS" }
    );

    assert.equal(assignment.status, 403);
    assert.equal(status.status, 403);
  });
});

test("Contrat API : PATCH refuse les données ambiguës", async () => {
  await withFixture(async ({ admin, tech, ownAssigned }) => {
    for (const body of [
      {},
      { status: "INVALIDE" },
      { technicianId: "1" },
      { status: "EN_COURS", technicianId: tech.id },
      { status: "EN_COURS", unexpected: true },
    ]) {
      const response = await patchTicketAs(
        admin,
        ownAssigned.id,
        body
      );

      assert.equal(response.status, 400);
    }

    for (const id of ["0", "abc", "2147483648"]) {
      const response = await patchTicketAs(
        admin,
        id,
        { status: "EN_COURS" }
      );

      assert.equal(response.status, 400);
    }
  });
});

test("Contrat API : PATCH refuse un ticket fermé", async () => {
  await withFixture(async ({ admin, ownAssigned }) => {
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "FERME" },
    });

    const response = await patchTicketAs(
      admin,
      ownAssigned.id,
      { status: "RESOLU" }
    );

    assert.equal(response.status, 409);
  });
});

test("Contrat API : PATCH nécessite une authentification", async () => {
  const response = await patchTicketAs(
    null,
    1,
    { status: "EN_COURS" }
  );

  assert.equal(response.status, 401);
});


test("ADMIN prend un ticket libre et journalise la transition", async () => {
  await withFixture(async ({ admin, ownUnassigned }) => {
    const response = await patchTicketAs(admin, ownUnassigned.id, {
      technicianId: admin.id,
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.technicianId, admin.id);
    assert.equal(response.body.status, "EN_COURS");
    const events = await prisma.ticketEvent.findMany({
      where: { ticketId: ownUnassigned.id },
      orderBy: { id: "asc" },
    });
    assert.deepEqual(events.map(event => event.type), [
      "ASSIGNMENT_CHANGED", "STATUS_CHANGED",
    ]);
    assert.equal(events[0].toTechnicianId, admin.id);
    assert.equal(events[1].toStatus, "EN_COURS");
  });
});
