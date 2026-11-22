import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import request from "supertest";

import { app } from "../src/app.js";
import { prisma } from "../src/db.js";
import { signToken } from "../src/services/auth.service.js";

assert.equal(
  process.env.DATABASE_URL,
  "file:/app/prisma/helpjs.test.db",
  "La base de test isolée est obligatoire"
);

function getDashboard(user) {
  const token = signToken({
    id: user.id,
    email: user.email,
    role: user.role,
  });

  return request(app)
    .get("/tickets")
    .set("Cookie", `token=${token}`);
}

async function withFixture(callback) {
  const userIds = [];
  const ticketIds = [];

  async function createUser(role) {
    const user = await prisma.user.create({
      data: {
        email: `web-${randomUUID()}@example.test`,
        passwordHash: "hash-fictif",
        role,
      },
    });

    userIds.push(user.id);
    return user;
  }

  async function createTicket(title, author, technician = null) {
    const ticket = await prisma.ticket.create({
      data: {
        title,
        description: "Description du problème rencontré",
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

    const suffix = randomUUID();

    const ownAssigned = await createTicket(
      `Owner assigned ${suffix}`, owner, tech
    );
    const ownUnassigned = await createTicket(
      `Owner unassigned ${suffix}`, owner
    );
    const otherAssigned = await createTicket(
      `Other assigned ${suffix}`, other, tech
    );
    const otherUnassigned = await createTicket(
      `Other unassigned ${suffix}`, other
    );

    await callback({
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
    await prisma.ticket.deleteMany({
      where: { id: { in: ticketIds } },
    });

    await prisma.user.deleteMany({
      where: { id: { in: userIds } },
    });
  }
}

test("GET /tickets redirige un visiteur non connecté", async () => {
  const response = await request(app).get("/tickets");

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, "/login");
});

test("GET /tickets rend une page HTML", async () => {
  await withFixture(async ({ owner }) => {
    const response = await getDashboard(owner);

    assert.equal(response.status, 200);
    assert.match(response.headers["content-type"], /text\/html/);
    assert.match(response.text, /Mes tickets/);
  });
});

test("USER voit uniquement ses propres tickets", async () => {
  await withFixture(async (data) => {
    const response = await getDashboard(data.owner);

    assert.equal(response.status, 200);
    assert.ok(response.text.includes(data.ownAssigned.title));
    assert.ok(response.text.includes(data.ownUnassigned.title));
    assert.ok(!response.text.includes(data.otherAssigned.title));
    assert.ok(!response.text.includes(data.otherUnassigned.title));
  });
});

test("TECH voit uniquement les tickets qui lui sont assignés", async () => {
  await withFixture(async (data) => {
    const response = await getDashboard(data.tech);

    assert.equal(response.status, 200);
    assert.ok(response.text.includes(data.ownAssigned.title));
    assert.ok(response.text.includes(data.otherAssigned.title));
    assert.ok(!response.text.includes(data.ownUnassigned.title));
    assert.ok(!response.text.includes(data.otherUnassigned.title));
  });
});

test("ADMIN voit tous les tickets", async () => {
  await withFixture(async (data) => {
    const response = await getDashboard(data.admin);

    assert.equal(response.status, 200);

    for (const ticket of [
      data.ownAssigned,
      data.ownUnassigned,
      data.otherAssigned,
      data.otherUnassigned,
    ]) {
      assert.ok(response.text.includes(ticket.title));
    }
  });
});

test("Un utilisateur sans ticket voit un état vide", async () => {
  await withFixture(async ({ empty }) => {
    const response = await getDashboard(empty);

    assert.equal(response.status, 200);
    assert.match(response.text, /Aucun ticket/);
  });
});

test("Les contenus des tickets sont échappés en HTML", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: {
        title: '<script>alert("xss")</script>',
        description: '<img src=x onerror=alert(1)>',
      },
    });

    const response = await getDashboard(owner);

    assert.equal(response.status, 200);
    assert.match(response.text, /&lt;script&gt;/);
    assert.match(response.text, /&lt;img/);
    assert.doesNotMatch(response.text, /<script>alert/);
    assert.doesNotMatch(response.text, /<img src=x/);
  });
});

test("GET /login affiche le formulaire de connexion", async () => {
  const response = await request(app).get("/login");

  assert.equal(response.status, 200);
  assert.match(response.headers["content-type"], /text\/html/);
  assert.match(response.text, /Connexion/);
  assert.match(response.text, /name="email"/);
  assert.match(response.text, /name="password"/);
  assert.match(response.text, /\/api\/auth\/login/);
});

test("GET /login redirige un utilisateur déjà connecté", async () => {
  await withFixture(async ({ owner }) => {
    const token = signToken({
      id: owner.id,
      email: owner.email,
      role: owner.role,
    });

    const response = await request(app)
      .get("/login")
      .set("Cookie", `token=${token}`);

    assert.equal(response.status, 302);
    assert.equal(response.headers.location, "/tickets");
  });
});

test("GET /register affiche le formulaire d'inscription", async () => {
  const response = await request(app).get("/register");

  assert.equal(response.status, 200);
  assert.match(response.headers["content-type"], /text\/html/);
  assert.match(response.text, /Inscription/);
  assert.match(response.text, /name="email"/);
  assert.match(response.text, /name="password"/);
  assert.match(response.text, /name="passwordConfirmation"/);
  assert.match(response.text, /\/api\/auth\/register/);
  assert.match(response.text, /href="\/login"/);
});

test("GET /register redirige un utilisateur déjà connecté", async () => {
  await withFixture(async ({ owner }) => {
    const token = signToken({
      id: owner.id,
      email: owner.email,
      role: owner.role,
    });

    const response = await request(app)
      .get("/register")
      .set("Cookie", `token=${token}`);

    assert.equal(response.status, 302);
    assert.equal(response.headers.location, "/tickets");
  });
});

test("GET /register reste accessible avec un JWT invalide", async () => {
  const response = await request(app)
    .get("/register")
    .set("Cookie", "token=invalid-token");

  assert.equal(response.status, 200);
  assert.match(
    (response.headers["set-cookie"] ?? []).join("; "),
    /token=;/
  );
});

test("La connexion propose un lien vers l'inscription", async () => {
  const response = await request(app).get("/login");

  assert.equal(response.status, 200);
  assert.match(response.text, /href="\/register"/);
});

test("Le tableau de bord propose une déconnexion", async () => {
  await withFixture(async ({ owner }) => {
    const response = await getDashboard(owner);

    assert.equal(response.status, 200);
    assert.match(response.text, /action="\/api\/auth\/logout"/);
    assert.match(response.text, /Se déconnecter/);
    assert.match(response.text, /method="post"/);
  });
});

test("GET / redirige un visiteur vers la connexion", async () => {
  const response = await request(app).get("/");

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, "/login");
});

test("GET / redirige un utilisateur connecté vers ses tickets", async () => {
  await withFixture(async ({ owner }) => {
    const token = signToken({
      id: owner.id,
      email: owner.email,
      role: owner.role,
    });

    const response = await request(app)
      .get("/")
      .set("Cookie", `token=${token}`);

    assert.equal(response.status, 302);
    assert.equal(response.headers.location, "/tickets");
  });
});
