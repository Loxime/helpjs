import { test } from "node:test";
import { runInNewContext } from "node:vm";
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

test("TECH voit tous les tickets sur le tableau de bord", async () => {
  await withFixture(async (data) => {
    const response = await getDashboard(data.tech);

    assert.equal(response.status, 200);
    assert.ok(response.text.includes(data.ownAssigned.title));
    assert.ok(response.text.includes(data.otherAssigned.title));
    assert.ok(response.text.includes(data.ownUnassigned.title));
    assert.ok(response.text.includes(data.otherUnassigned.title));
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

function getTicketDetailAs(user, id, query = {}, claimedRole = user.role) {
  const token = signToken({
    id: user.id,
    email: user.email,
    role: claimedRole,
  });

  return request(app)
    .get(`/tickets/${id}`)
    .set("Cookie", `token=${token}`)
    .query(query);
}

test("Le détail d'un ticket nécessite une connexion", async () => {
  const response = await request(app).get("/tickets/1");

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, "/login");
});

test("USER consulte le détail et les commentaires de son ticket", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    await prisma.comment.create({
      data: {
        content: "Premier commentaire de test",
        authorId: owner.id,
        ticketId: ownAssigned.id,
      },
    });

    const response = await getTicketDetailAs(owner, ownAssigned.id);

    assert.equal(response.status, 200);
    assert.match(response.headers["content-type"], /text\/html/);
    assert.ok(response.text.includes(ownAssigned.title));
    assert.ok(response.text.includes(ownAssigned.description));
    assert.ok(response.text.includes("Premier commentaire de test"));
    assert.match(response.text, /Commentaires/);
    assert.match(response.text, /Historique/);
  });
});

test("TECH consulte les détails assignés et non assignés", async () => {
  await withFixture(async ({ tech, ownAssigned, ownUnassigned }) => {
    const allowed = await getTicketDetailAs(tech, ownAssigned.id);
    const unassigned = await getTicketDetailAs(tech, ownUnassigned.id);

    assert.equal(allowed.status, 200);
    assert.equal(unassigned.status, 200);
  });
});

test("ADMIN consulte les tickets de différents auteurs", async () => {
  await withFixture(async ({ admin, ownAssigned, otherUnassigned }) => {
    for (const ticket of [ownAssigned, otherUnassigned]) {
      const response = await getTicketDetailAs(admin, ticket.id);

      assert.equal(response.status, 200);
      assert.ok(response.text.includes(ticket.title));
    }
  });
});

test("Le détail masque les tickets des autres utilisateurs", async () => {
  await withFixture(async ({ owner, otherUnassigned }) => {
    const denied = await getTicketDetailAs(owner, otherUnassigned.id);
    const forged = await getTicketDetailAs(
      owner, otherUnassigned.id, {}, "ADMIN"
    );

    assert.equal(denied.status, 404);
    assert.equal(forged.status, 404);
  });
});

test("Le détail valide les identifiants et les curseurs", async () => {
  await withFixture(async ({ admin, ownAssigned }) => {
    for (const id of ["abc", "0", "2147483648"]) {
      const response = await getTicketDetailAs(admin, id);
      assert.equal(response.status, 400);
    }

    const missing = await getTicketDetailAs(admin, 2147483647);
    assert.equal(missing.status, 404);

    for (const cursor of ["abc", "0", "2147483648"]) {
      const response = await getTicketDetailAs(
        admin, ownAssigned.id, { cursor }
      );

      assert.equal(response.status, 400);
    }
  });
});

test("Le détail échappe les contenus des tickets et commentaires", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { title: '<script>alert("ticket")</script>' },
    });

    await prisma.comment.create({
      data: {
        content: '<img src=x onerror=alert("comment")>',
        authorId: owner.id,
        ticketId: ownAssigned.id,
      },
    });

    const response = await getTicketDetailAs(owner, ownAssigned.id);

    assert.equal(response.status, 200);
    assert.match(response.text, /&lt;script&gt;/);
    assert.match(response.text, /&lt;img/);
    assert.doesNotMatch(response.text, /<script>alert/);
    assert.doesNotMatch(response.text, /<img src=x/);
  });
});

test("L'historique du détail est paginé sans doublon", async () => {
  await withFixture(async ({ admin, ownAssigned }) => {
    const events = [];

    for (let i = 0; i < 21; i++) {
      const event = await prisma.ticketEvent.create({
        data: {
          type: "STATUS_CHANGED",
          actorId: admin.id,
          ticketId: ownAssigned.id,
          fromStatus: "OUVERT",
          toStatus: "EN_COURS",
        },
      });

      events.push(event);
    }

    const firstPage = await getTicketDetailAs(admin, ownAssigned.id);

    assert.equal(firstPage.status, 200);
    assert.match(
      firstPage.text,
      new RegExp(`cursor=${events[19].id}`)
    );
    assert.doesNotMatch(
      firstPage.text,
      new RegExp(`data-event-id="${events[20].id}"`)
    );

    const secondPage = await getTicketDetailAs(
      admin,
      ownAssigned.id,
      { cursor: String(events[19].id) }
    );

    assert.equal(secondPage.status, 200);
    assert.match(
      secondPage.text,
      new RegExp(`data-event-id="${events[20].id}"`)
    );
  });
});

test("Le tableau de bord propose un lien vers chaque ticket visible", async () => {
  await withFixture(async ({ owner, ownAssigned, ownUnassigned, otherAssigned }) => {
    const response = await getDashboard(owner);

    assert.equal(response.status, 200);
    assert.ok(response.text.includes(`href="/tickets/${ownAssigned.id}"`));
    assert.ok(response.text.includes(`href="/tickets/${ownUnassigned.id}"`));
    assert.ok(!response.text.includes(`href="/tickets/${otherAssigned.id}"`));
  });
});

test("Un utilisateur peut accéder au formulaire de commentaire", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    const response = await getTicketDetailAs(owner, ownAssigned.id);

    assert.equal(response.status, 200);
    assert.match(
      response.text,
      new RegExp(`action="/api/tickets/${ownAssigned.id}/comments"`)
    );
    assert.match(response.text, /id="comment-form"/);
    assert.match(response.text, /name="content"/);
  });
});

test("Un technicien assigné peut accéder au formulaire", async () => {
  await withFixture(async ({ tech, ownAssigned }) => {
    const response = await getTicketDetailAs(tech, ownAssigned.id);

    assert.equal(response.status, 200);
    assert.match(response.text, /id="comment-form"/);
  });
});

test("Un ticket fermé affiche les commentaires sans formulaire", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "FERME" },
    });

    const response = await getTicketDetailAs(owner, ownAssigned.id);

    assert.equal(response.status, 200);
    assert.match(response.text, /Commentaires/);
    assert.doesNotMatch(response.text, /id="comment-form"/);
  });
});

test("TECH peut démarrer un ticket ouvert qui lui est assigné", async () => {
  await withFixture(async ({ tech, ownAssigned }) => {
    const response = await getTicketDetailAs(tech, ownAssigned.id);

    assert.equal(response.status, 200);
    assert.match(response.text, /id="status-form"/);
    assert.match(response.text, /value="EN_COURS"/);
    assert.match(response.text, /value="RESOLU"/);
    assert.doesNotMatch(response.text, /value="FERME"/);
    assert.match(
      response.text,
      new RegExp(`action="/api/tickets/${ownAssigned.id}/status"`)
    );
  });
});

test("USER peut rouvrir mais pas fermer son ticket résolu", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    const opened = await getTicketDetailAs(owner, ownAssigned.id);
    assert.equal(opened.status, 200);
    assert.doesNotMatch(opened.text, /id="status-form"/);

    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "RESOLU" },
    });

    const resolved = await getTicketDetailAs(owner, ownAssigned.id);

    assert.equal(resolved.status, 200);
    assert.match(resolved.text, /value="OUVERT"/);
    assert.doesNotMatch(resolved.text, /value="FERME"/);
  });
});

test("ADMIN ne peut démarrer un ticket sans technicien", async () => {
  await withFixture(async ({ admin, ownAssigned, ownUnassigned }) => {
    const assigned = await getTicketDetailAs(admin, ownAssigned.id);
    const unassigned = await getTicketDetailAs(admin, ownUnassigned.id);

    assert.equal(assigned.status, 200);
    assert.match(assigned.text, /value="EN_COURS"/);

    assert.equal(unassigned.status, 200);
    assert.doesNotMatch(unassigned.text, /id="status-form"/);
  });
});

test("TECH peut résoudre et reprendre un ticket sans le fermer", async () => {
  await withFixture(async ({ tech, ownAssigned }) => {
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "EN_COURS" },
    });

    const response = await getTicketDetailAs(tech, ownAssigned.id);

    assert.equal(response.status, 200);
    assert.match(response.text, /value="RESOLU"/);
    assert.doesNotMatch(response.text, /value="FERME"/);
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "RESOLU" },
    });
    const resolved = await getTicketDetailAs(tech, ownAssigned.id);
    assert.equal(resolved.status, 200);
    assert.match(resolved.text, /value="EN_COURS"/);
    assert.doesNotMatch(resolved.text, /value="FERME"/);
  });
});

test("ADMIN peut fermer un ticket résolu depuis l'interface", async () => {
  await withFixture(async ({ admin, ownAssigned }) => {
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "RESOLU" },
    });

    const response = await getTicketDetailAs(admin, ownAssigned.id);

    assert.equal(response.status, 200);
    assert.match(response.text, /id="status-form"/);
    assert.match(response.text, /value="FERME"/);
  });
});

test("Un ticket fermé ne présente aucune action de statut", async () => {
  await withFixture(async ({ admin, ownAssigned }) => {
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "FERME" },
    });

    const response = await getTicketDetailAs(admin, ownAssigned.id);

    assert.equal(response.status, 200);
    assert.doesNotMatch(response.text, /id="status-form"/);
  });
});

test("Un rôle ADMIN falsifié ne débloque pas les actions", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    const response = await getTicketDetailAs(
      owner,
      ownAssigned.id,
      {},
      "ADMIN"
    );

    assert.equal(response.status, 200);
    assert.doesNotMatch(response.text, /id="status-form"/);
  });
});

test("ADMIN dispose du formulaire d'affectation", async () => {
  await withFixture(async ({ admin, ownAssigned }) => {
    const response = await getTicketDetailAs(admin, ownAssigned.id);

    assert.equal(response.status, 200);
    assert.match(response.text, /id="assignment-form"/);
    assert.match(response.text, /name="technicianId"/);
    assert.match(
      response.text,
      new RegExp(`action="/api/tickets/${ownAssigned.id}/assignment"`)
    );
  });
});

test("ADMIN voit le technicien actuel et peut désaffecter", async () => {
  await withFixture(async ({ admin, tech, ownAssigned }) => {
    const response = await getTicketDetailAs(admin, ownAssigned.id);

    assert.equal(response.status, 200);
    assert.ok(response.text.includes(tech.email));
    assert.ok(response.text.includes(`value="${tech.id}" selected`));
    assert.match(response.text, /value=""[^>]*>Non assigné/);
  });
});

test("Un ticket non assigné propose l'option Non assigné", async () => {
  await withFixture(async ({ admin, ownUnassigned }) => {
    const response = await getTicketDetailAs(admin, ownUnassigned.id);

    assert.equal(response.status, 200);
    assert.match(response.text, /value="" selected>Non assigné/);
  });
});

test("USER et TECH ne disposent pas du formulaire d'affectation", async () => {
  await withFixture(async ({ owner, tech, ownAssigned }) => {
    for (const user of [owner, tech]) {
      const response = await getTicketDetailAs(user, ownAssigned.id);

      assert.equal(response.status, 200);
      assert.doesNotMatch(response.text, /id="assignment-form"/);
    }

    const forged = await getTicketDetailAs(
      owner,
      ownAssigned.id,
      {},
      "ADMIN"
    );

    assert.equal(forged.status, 200);
    assert.doesNotMatch(forged.text, /id="assignment-form"/);
  });
});

test("Le formulaire exclut les techniciens inactifs", async () => {
  await withFixture(async ({ admin, tech, owner, ownAssigned }) => {
    const inactive = await prisma.user.create({
      data: {
        email: `inactive-${randomUUID()}@example.test`,
        passwordHash: "hash-fictif",
        role: "TECH",
        disabledAt: new Date(),
      },
    });

    const anonymized = await prisma.user.create({
      data: {
        email: `anon-${randomUUID()}@example.test`,
        passwordHash: "hash-fictif",
        role: "TECH",
        anonymizedAt: new Date(),
      },
    });

    try {
      const response = await getTicketDetailAs(admin, ownAssigned.id);

      assert.equal(response.status, 200);
      assert.ok(response.text.includes(tech.email));
      assert.ok(!response.text.includes(inactive.email));
      assert.ok(!response.text.includes(anonymized.email));
      assert.ok(!response.text.includes(owner.email));
    } finally {
      await prisma.user.deleteMany({
        where: { id: { in: [inactive.id, anonymized.id] } },
      });
    }
  });
});

test("La création d'un ticket nécessite une connexion", async () => {
  const response = await request(app).get("/tickets/new");

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, "/login");
});

test("USER accède à la page de création", async () => {
  await withFixture(async ({ owner }) => {
    const response = await getDashboard(owner);
    assert.equal(response.status, 200);

    const token = signToken(owner);
    const page = await request(app)
      .get("/tickets/new")
      .set("Cookie", `token=${token}`);

    assert.equal(page.status, 200);
    assert.match(page.headers["content-type"], /text\/html/);
    assert.match(page.text, /Nouveau ticket/);
  });
});

test("TECH et ADMIN accèdent à la création de tickets", async () => {
  await withFixture(async ({ tech, admin }) => {
    for (const user of [tech, admin]) {
      const token = signToken(user);

      const response = await request(app)
        .get("/tickets/new")
        .set("Cookie", `token=${token}`);

      assert.equal(response.status, 200);
    }
  });
});

test("Le formulaire utilise les champs de l'API existante", async () => {
  await withFixture(async ({ owner }) => {
    const token = signToken(owner);

    const response = await request(app)
      .get("/tickets/new")
      .set("Cookie", `token=${token}`);

    assert.equal(response.status, 200);
    assert.match(response.text, /action="\/api\/tickets"/);
    assert.match(response.text, /name="title"/);
    assert.match(response.text, /name="description"/);
    assert.match(response.text, /name="priority"/);

    for (const priority of ["BASSE", "NORMALE", "HAUTE"]) {
      assert.ok(response.text.includes(`value="${priority}"`));
    }
  });
});

test("Tous les utilisateurs connectés disposent du lien Nouveau ticket", async () => {
  await withFixture(async ({ owner, tech, admin, empty }) => {
    for (const user of [owner, tech, admin, empty]) {
      const response = await getDashboard(user);

      assert.equal(response.status, 200);
      assert.match(response.text, /href="\/tickets\/new"/);
      assert.match(response.text, /Nouveau ticket/);
    }
  });
});

test("La création de tickets utilise le CSS partagé", async () => {
  await withFixture(async ({ owner }) => {
    const token = signToken(owner);

    const page = await request(app)
      .get("/tickets/new")
      .set("Cookie", `token=${token}`);

    assert.equal(page.status, 200);

    assert.match(
      page.text,
      /<link rel="stylesheet" href="\/assets\/css\/common\.css">/
    );

    assert.match(
      page.text,
      /<body class="helpjs-v2 ticket-create-page create-ticket-v2">/
    );

    assert.doesNotMatch(page.text, /<style>/);

    const stylesheet = await request(app)
      .get("/assets/css/common.css");

    assert.equal(stylesheet.status, 200);
    assert.match(stylesheet.text, /\.ticket-create-page main\s*\{/);
    assert.match(stylesheet.text, /\.ticket-create-page \.panel\s*\{/);
  });
});

test("Le tableau de bord charge ses feuilles CSS externes", async () => {
  await withFixture(async ({ owner }) => {
    const page = await getDashboard(owner);

    assert.equal(page.status, 200);
    assert.match(
      page.text,
      /href="\/assets\/css\/common\.css"/
    );
    assert.match(
      page.text,
      /href="\/assets\/css\/tickets\.css"/
    );
    assert.doesNotMatch(page.text, /<style>/);

    const css = await request(app)
      .get("/assets/css/tickets.css");

    assert.equal(css.status, 200);
    assert.match(css.headers["content-type"], /text\/css/);
    assert.match(css.text, /\.ticket-title/);
    assert.match(css.text, /\.create-ticket-link/);
  });
});

test("Le détail d'un ticket charge ses feuilles CSS externes", async () => {
  await withFixture(async ({ admin, ownAssigned }) => {
    const page = await getTicketDetailAs(admin, ownAssigned.id);

    assert.equal(page.status, 200);

    assert.match(page.text, /class="helpjs-v2 ticket-detail-v2"/);
    assert.match(page.text, /class="app-sidebar"/);
    assert.match(page.text, /id="logout-form"/);
    assert.match(page.text, /id="back-to-tickets"/);
    assert.match(page.text, /href="\/assets\/css\/ui-v2\.css"/);

    assert.match(
      page.text,
      /href="\/assets\/css\/common\.css"/
    );

    assert.match(
      page.text,
      /href="\/assets\/css\/ticket\.css"/
    );

    assert.doesNotMatch(page.text, /<style>/);

    const stylesheet = await request(app)
      .get("/assets/css/ticket.css");

    assert.equal(stylesheet.status, 200);
    assert.match(stylesheet.headers["content-type"], /text\/css/);

    assert.match(stylesheet.text, /\.panel/);
    assert.match(stylesheet.text, /#comment-form/);
    assert.match(stylesheet.text, /#status-form/);
    assert.match(stylesheet.text, /#assignment-form/);

    assert.equal(
      (page.text.match(/<script>/g) ?? []).length,
      5
    );
  });
});

test("TECH ne voit pas d'action de statut sur le ticket d'un collègue", async () => {
  await withFixture(async ({ owner, tech, otherAssigned }) => {
    await prisma.user.update({
      where: { id: owner.id },
      data: { role: "TECH" },
    });
    await prisma.ticket.update({
      where: { id: otherAssigned.id },
      data: { technicianId: owner.id },
    });

    const response = await getTicketDetailAs(tech, otherAssigned.id);

    assert.equal(response.status, 200);
    assert.ok(response.text.includes(otherAssigned.title));
    assert.ok(!response.text.includes(
      `action="/api/tickets/${otherAssigned.id}/status"`
    ));
  });
});

test("TECH peut prendre en charge un ticket ouvert non assigné", async () => {
  await withFixture(async ({ tech, ownUnassigned }) => {
    const response = await getTicketDetailAs(tech, ownUnassigned.id);

    assert.equal(response.status, 200);
    assert.match(response.text, /id="claim-form"/);
    assert.match(response.text, /Prendre en charge/);

    assert.ok(response.text.includes(
      `action="/api/tickets/${ownUnassigned.id}/assignment"`
    ));

    assert.match(
      response.text,
      new RegExp(`name="technicianId"\\s+value="${tech.id}"`)
    );

    assert.match(
      response.text,
      /document\.querySelector\("#claim-form"\)/
    );

    assert.doesNotMatch(response.text, /id="assignment-form"/);
  });
});

test("Le bouton de prise en charge est réservé aux tickets libres et au staff", async () => {
  await withFixture(async ({ owner, tech, admin, ownAssigned, ownUnassigned }) => {
    for (const [user, ticket] of [
      [owner, ownUnassigned],
      [tech, ownAssigned],
    ]) {
      const response = await getTicketDetailAs(user, ticket.id);

      assert.equal(response.status, 200);
      assert.doesNotMatch(response.text, /id="claim-form"/);
    }

    const response = await getTicketDetailAs(admin, ownUnassigned.id);
    assert.equal(response.status, 200);
    assert.match(response.text, /id="claim-form"/);
    assert.match(response.text, /id="assignment-form"/);
  });
});

test("TECH ne peut prendre en charge un ticket qui n'est plus ouvert", async () => {
  await withFixture(async ({ tech, ownUnassigned }) => {
    for (const status of ["EN_COURS", "RESOLU", "FERME"]) {
      await prisma.ticket.update({
        where: { id: ownUnassigned.id },
        data: { status },
      });

      const response = await getTicketDetailAs(tech, ownUnassigned.id);

      assert.equal(response.status, 200);
      assert.doesNotMatch(response.text, /id="claim-form"/);
    }
  });
});

test("TECH peut filtrer ses tickets sur le tableau de bord", async () => {
  await withFixture(async ({
    tech,
    ownAssigned,
    ownUnassigned,
    otherAssigned,
  }) => {
    await prisma.ticket.updateMany({
      where: { id: { in: [ownAssigned.id, otherAssigned.id] } },
      data: { status: "RESOLU" },
    });

    const response = await getDashboard(tech)
      .query({ status: "RESOLU" });

    assert.equal(response.status, 200);
    assert.match(response.text, /Tickets à traiter/);
    assert.match(response.text, /id="ticket-status-filter"/);
    assert.match(response.text, /value="RESOLU" selected/);

    assert.ok(response.text.includes(ownAssigned.title));
    assert.ok(response.text.includes(otherAssigned.title));
    assert.ok(!response.text.includes(ownUnassigned.title));
  });
});

test("USER conserve ses permissions et peut afficher tous ses tickets", async () => {
  await withFixture(async ({
    owner,
    ownAssigned,
    ownUnassigned,
    otherAssigned,
  }) => {
    await prisma.ticket.updateMany({
      where: { id: { in: [ownAssigned.id, otherAssigned.id] } },
      data: { status: "RESOLU" },
    });

    const filtered = await getDashboard(owner)
      .query({ status: "RESOLU" });

    assert.equal(filtered.status, 200);
    assert.ok(filtered.text.includes(ownAssigned.title));
    assert.ok(!filtered.text.includes(ownUnassigned.title));
    assert.ok(!filtered.text.includes(otherAssigned.title));

    const all = await getDashboard(owner)
      .query({ status: "" });

    assert.equal(all.status, 200);
    assert.ok(all.text.includes(ownAssigned.title));
    assert.ok(all.text.includes(ownUnassigned.title));
    assert.ok(!all.text.includes(otherAssigned.title));
    assert.match(all.text, /value="" selected/);
  });
});

test("Le tableau de bord refuse les filtres invalides", async () => {
  await withFixture(async ({ owner }) => {
    for (const query of [
      { status: "INVALIDE" },
      { status: "ouvert" },
      { status: ["OUVERT", "FERME"] },
      { unexpected: "value" },
    ]) {
      const response = await getDashboard(owner).query(query);
      assert.equal(response.status, 400);
    }
  });
});

test("Les liens des tickets conservent le filtre actif", async () => {
  await withFixture(async ({
    owner,
    ownAssigned,
    ownUnassigned,
  }) => {
    await prisma.ticket.update({
      where: { id: ownAssigned.id },
      data: { status: "RESOLU" },
    });

    const filtered = await getDashboard(owner)
      .query({ status: "RESOLU" });

    assert.equal(filtered.status, 200);

    assert.ok(filtered.text.includes(
      `href="/tickets/${ownAssigned.id}?status=RESOLU"`
    ));

    assert.ok(!filtered.text.includes(ownUnassigned.title));

    const unfiltered = await getDashboard(owner);

    assert.equal(unfiltered.status, 200);
    assert.ok(unfiltered.text.includes(
      `href="/tickets/${ownAssigned.id}"`
    ));
  });
});

test("Le lien de retour conserve le filtre et la pagination", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    const response = await getTicketDetailAs(
      owner,
      ownAssigned.id,
      { status: "RESOLU" }
    );

    assert.equal(response.status, 200);

    const script = Array.from(
      response.text.matchAll(/<script>(.*?)<\/script>/gs),
      (match) => match[1]
    ).find((content) =>
      content.includes("back-to-tickets")
    );

    assert.ok(script);

    function executeNavigation(search) {
      const backLink = { href: "/tickets" };
      const nextPageLink = {
        href: `http://localhost/tickets/${ownAssigned.id}?cursor=25`,
      };

      const elements = {
        "#back-to-tickets": backLink,
        ".next-page": nextPageLink,
      };

      runInNewContext(script, {
        document: {
          querySelector(selector) {
            return elements[selector] ?? null;
          },
        },
        window: {
          location: { search },
        },
        URL,
        URLSearchParams,
      });

      return { backLink, nextPageLink };
    }

    const filtered = executeNavigation("?status=RESOLU");

    assert.equal(
      filtered.backLink.href,
      "/tickets?status=RESOLU"
    );

    assert.equal(
      filtered.nextPageLink.href,
      `/tickets/${ownAssigned.id}?cursor=25&status=RESOLU`
    );

    const invalid = executeNavigation("?status=INVALIDE");

    assert.equal(invalid.backLink.href, "/tickets");
    assert.equal(
      invalid.nextPageLink.href,
      `http://localhost/tickets/${ownAssigned.id}?cursor=25`
    );
  });
});

test("Le temps réel du tableau de bord est réservé aux TECH et ADMIN", async () => {
  await withFixture(async ({ owner, tech, admin }) => {
    for (const user of [tech, admin]) {
      const response = await getDashboard(user);

      assert.equal(response.status, 200);
      assert.match(
        response.text,
        /src="\/socket\.io\/socket\.io\.js"/
      );
      assert.match(
        response.text,
        /src="\/assets\/js\/tickets-realtime\.js"/
      );
    }

    const userResponse = await getDashboard(owner);

    assert.equal(userResponse.status, 200);
    assert.doesNotMatch(
      userResponse.text,
      /src="\/assets\/js\/tickets-realtime\.js"/
    );
  });
});

test("Un nouveau ticket actualise le tableau sans recharger la page", async () => {
  const asset = await request(app)
    .get("/assets/js/tickets-realtime.js");

  assert.equal(asset.status, 200);
  assert.doesNotMatch(
    asset.text,
    /innerHTML|insertAdjacentHTML/
  );

  const listeners = new Map();
  let renderedPanel = null;
  let requestedUrl = null;

  const currentPanel = {
    replaceWith(node) {
      renderedPanel = node;
    },
  };

  const currentSubtitle = {
    textContent: "0 ticket(s) accessibles",
  };

  const updatedPanel = { kind: "updated-table" };
  const updatedSubtitle = {
    textContent: "1 ticket(s) accessibles",
  };

  const browser = {
    location: {
      pathname: "/tickets",
      search: "?status=OUVERT",
    },

    io() {
      return {
        on(event, handler) {
          listeners.set(event, handler);
        },
      };
    },

    async fetch(url, options) {
      requestedUrl = url;

      assert.equal(options.credentials, "same-origin");

      return {
        ok: true,
        redirected: false,
        async text() {
          return "<html>Updated dashboard</html>";
        },
      };
    },

    DOMParser: class {
      parseFromString() {
        return {
          querySelector(selector) {
            if (selector === ".subtitle") {
              return updatedSubtitle;
            }

            return updatedPanel;
          },
        };
      }
    },
  };

  const document = {
    querySelector(selector) {
      if (selector === ".subtitle") {
        return currentSubtitle;
      }

      return currentPanel;
    },

    importNode(node) {
      return node;
    },
  };

  runInNewContext(asset.text, {
    window: browser,
    document,
  });

  assert.equal(typeof listeners.get("ticket:created"), "function");

  await listeners.get("ticket:created")({
    id: 123,
    title: "Nouveau ticket",
  });

  assert.equal(requestedUrl, "/tickets?status=OUVERT");
  assert.equal(renderedPanel, updatedPanel);
  assert.equal(
    currentSubtitle.textContent,
    "1 ticket(s) accessibles"
  );
});

test("La fiche ticket charge le temps réel et identifie ses données", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    const response = await getTicketDetailAs(owner, ownAssigned.id);

    assert.equal(response.status, 200);
    assert.ok(response.text.includes(
      `data-ticket-id="${ownAssigned.id}"`
    ));
    assert.match(response.text, /data-ticket-status="OUVERT"/);
    assert.match(response.text, /id="ticket-status"/);
    assert.match(response.text, /id="ticket-comments"/);
    assert.match(
      response.text,
      /src="\/socket\.io\/socket\.io\.js"/
    );
    assert.match(
      response.text,
      /src="\/assets\/js\/ticket-realtime\.js"/
    );
  });
});

test("Le client temps réel actualise statut et commentaires sans HTML injecté", async () => {
  const asset = await request(app)
    .get("/assets/js/ticket-realtime.js");

  assert.equal(asset.status, 200);
  assert.doesNotMatch(asset.text, /innerHTML|insertAdjacentHTML/);

  const listeners = new Map();
  const requests = [];

  const statusBadge = { textContent: "Statut : OUVERT" };
  const statusForm = { hidden: false };
  const commentForm = { hidden: false };

  const commentsContainer = {
    children: [],
    replaceChildren(...children) {
      this.children = children;
    },
  };

  const elements = {
    "main[data-ticket-id]": {
      dataset: {
        ticketId: "42",
        ticketStatus: "OUVERT",
      },
    },
    "#ticket-status": statusBadge,
    "#ticket-comments": commentsContainer,
    "#status-form": statusForm,
    "#comment-form": commentForm,
    "#claim-form": null,
  };

  const document = {
    querySelector(selector) {
      return elements[selector] ?? null;
    },

    createElement(tag) {
      return {
        tag,
        className: "",
        textContent: "",
        children: [],
        append(...children) {
          this.children.push(...children);
        },
      };
    },
  };

  const browser = {
    io() {
      return {
        on(event, handler) {
          listeners.set(event, handler);
        },
        timeout() {
          return this;
        },
        async emitWithAck(event, payload) {
          assert.equal(event, "ticket:join");
          assert.equal(payload.ticketId, 42);
          return { ok: true };
        },
      };
    },

    async fetch(url, options) {
      requests.push(url);

      assert.equal(options.credentials, "same-origin");

      return {
        ok: true,
        async json() {
          if (url.endsWith("/comments")) {
            return [{
              id: 1,
              ticketId: 42,
              authorId: 7,
              content: "<img src=x onerror=alert(1)>",
              createdAt: "2026-11-28T12:00:00.000Z",
            }];
          }

          return { id: 42, status: "RESOLU" };
        },
      };
    },
  };

  runInNewContext(asset.text, {
    window: browser,
    document,
  });

  await listeners.get("connect")();

  assert.equal(statusBadge.textContent, "Statut : RESOLU");
  assert.equal(statusForm.hidden, true);
  assert.equal(commentForm.hidden, false);

  assert.deepEqual(
    requests,
    [
      "/api/tickets/42",
      "/api/tickets/42/comments",
    ]
  );

  assert.equal(commentsContainer.children.length, 1);

  const article = commentsContainer.children[0];
  assert.equal(
    article.children[1].textContent,
    "<img src=x onerror=alert(1)>"
  );

  await listeners.get("ticket:commented")({ ticketId: 42 });

  assert.equal(
    requests.filter((url) => url.endsWith("/comments")).length,
    2
  );
});

function getAdminUsersPage(user, claimedRole = user?.role) {
  const call = request(app).get("/admin/users");

  return user
    ? call.set("Cookie", `token=${signToken({
        ...user,
        role: claimedRole,
      })}`)
    : call;
}

test("Administration web : connexion obligatoire", async () => {
  const response = await getAdminUsersPage(null);

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, "/login");
});

test("Administration web : USER, TECH et JWT falsifié refusés", async () => {
  await withFixture(async ({ owner, tech }) => {
    assert.equal((await getAdminUsersPage(owner)).status, 403);
    assert.equal((await getAdminUsersPage(tech)).status, 403);

    assert.equal(
      (await getAdminUsersPage(owner, "ADMIN")).status,
      403
    );
  });
});

test("Administration web : ADMIN voit les comptes et les rôles", async () => {
  await withFixture(async ({ admin, owner, tech }) => {
    const response = await getAdminUsersPage(admin);

    assert.equal(response.status, 200);
    assert.match(response.text, /Gestion des utilisateurs/);

    for (const user of [admin, owner, tech]) {
      assert.ok(response.text.includes(user.email));
      assert.ok(response.text.includes(
        `data-user-id="${user.id}"`
      ));
    }

    assert.match(response.text, /value="USER"/);
    assert.match(response.text, /value="TECH"/);
    assert.match(response.text, /value="ADMIN"/);
    assert.doesNotMatch(response.text, /hash-fictif/);
    assert.doesNotMatch(response.text, /passwordHash/);
  });
});


test("Administration web : création AJAX et validation", async () => {
  await withFixture(async ({ admin }) => {
    const response = await getAdminUsersPage(admin);

    assert.equal(response.status, 200);
    assert.match(response.text, /id="show-create-user"/);
    assert.match(response.text, /id="create-user-form"/);
    assert.match(response.text, /action="\/api\/admin\/users"/);

    const script = [...response.text.matchAll(
      /<script>(.*?)<\/script>/gs
    )].map(match => match[1]).find(content =>
      content.includes('document.querySelector("#create-user-form")')
    );

    assert.ok(script);

    const requests = [];
    const listeners = new Map();
    const fields = {
      email: { value: "  created@example.test  ", focus() {} },
      role: { value: "TECH" },
      password: { value: "MotDePasse!123" },
    };

    let httpStatus = 409;
    let reloads = 0;
    let resets = 0;
    let toggleHandler;

    const panel = { hidden: true };
    const error = { hidden: true, textContent: "" };
    const button = { disabled: false };

    const toggle = {
      expanded: "false",
      setAttribute(name, value) {
        assert.equal(name, "aria-expanded");
        this.expanded = value;
      },
      addEventListener(name, callback) {
        assert.equal(name, "click");
        toggleHandler = callback;
      },
    };

    const form = {
      action: "/api/admin/users",
      elements: {
        namedItem(name) {
          assert.ok(fields[name]);
          return fields[name];
        },
      },
      querySelector(selector) {
        assert.equal(selector, 'button[type="submit"]');
        return button;
      },
      addEventListener(name, callback) {
        listeners.set(name, callback);
      },
      reset() {
        resets++;
      },
    };

    const elements = {
      "#show-create-user": toggle,
      "#create-user-panel": panel,
      "#create-user-form": form,
      "#create-user-error": error,
    };

    runInNewContext(script, {
      document: {
        querySelector(selector) {
          return elements[selector] ?? null;
        },
      },
      TextEncoder,
      window: {
        location: {
          reload() {
            reloads++;
          },
        },
        async fetch(url, options) {
          requests.push({ url, options });

          return {
            status: httpStatus,
            ok: httpStatus === 201,
            async json() {
              return httpStatus === 201
                ? {
                    id: 12345,
                    email: "created@example.test",
                    role: "TECH",
                  }
                : { error: "Email déjà utilisé" };
            },
          };
        },
      },
    });

    assert.equal(panel.hidden, true);

    toggleHandler();

    assert.equal(panel.hidden, false);
    assert.equal(toggle.expanded, "true");

    const submit = listeners.get("submit");
    assert.equal(typeof submit, "function");

    // Validation du mot de passe avant l'API.
    fields.password.value = "court";
    await submit({ preventDefault() {} });

    assert.equal(requests.length, 0);
    assert.equal(error.hidden, false);

    // Refus métier d'un e-mail déjà utilisé.
    fields.password.value = "MotDePasse!123";
    await submit({ preventDefault() {} });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, form.action);
    assert.equal(requests[0].options.method, "POST");
    assert.equal(
      requests[0].options.credentials,
      "same-origin"
    );

    assert.deepEqual(
      JSON.parse(requests[0].options.body),
      {
        email: "created@example.test",
        role: "TECH",
        password: "MotDePasse!123",
      }
    );

    assert.equal(error.textContent, "Email déjà utilisé");
    assert.equal(button.disabled, false);

    // Création réussie.
    httpStatus = 201;
    await submit({ preventDefault() {} });

    assert.equal(requests.length, 2);
    assert.equal(resets, 1);
    assert.equal(reloads, 1);
    assert.equal(button.disabled, false);
  });
});

test("Administration web : ADMIN ne peut modifier son propre rôle", async () => {
  await withFixture(async ({ admin, owner }) => {
    const response = await getAdminUsersPage(admin);

    const adminRow = response.text.match(
      new RegExp(
        `<tr data-user-id="${admin.id}">([\\s\\S]*?)<\\/tr>`
      )
    );

    const ownerRow = response.text.match(
      new RegExp(
        `<tr data-user-id="${owner.id}">([\\s\\S]*?)<\\/tr>`
      )
    );

    assert.ok(adminRow);
    assert.ok(ownerRow);

    assert.doesNotMatch(adminRow[1], /class="role-form"/);
    assert.match(adminRow[1], /Compte actuel/);

    assert.match(ownerRow[1], /class="role-form"/);
    assert.ok(ownerRow[1].includes(
      `action="/api/admin/users/${owner.id}/role"`
    ));
  });
});

test("Administration web : comptes inactifs masqués et HTML échappé", async () => {
  await withFixture(async ({
    admin,
    owner,
    other,
    empty,
  }) => {
    await prisma.user.update({
      where: { id: owner.id },
      data: {
        email: '<img src=x onerror=alert(1)>@example.test',
      },
    });

    await prisma.user.update({
      where: { id: other.id },
      data: { disabledAt: new Date() },
    });

    await prisma.user.update({
      where: { id: empty.id },
      data: { anonymizedAt: new Date() },
    });

    const response = await getAdminUsersPage(admin);

    assert.equal(response.status, 200);
    assert.doesNotMatch(response.text, /<img src=x/);
    assert.match(response.text, /&lt;img/);

    for (const id of [other.id, empty.id]) {
      assert.ok(!response.text.includes(
        `data-user-id="${id}"`
      ));
    }
  });
});

test("Administration web : formulaire AJAX confirme ou refuse la modification", async () => {
  await withFixture(async ({ admin, owner }) => {
    const response = await getAdminUsersPage(admin);

    assert.equal(response.status, 200);

    const script = response.text.match(
      /<script>([\s\S]*?)<\/script>/
    );

    assert.ok(script);

    const handlers = new Map();
    const requests = [];

    const select = { value: "TECH" };
    const button = { disabled: false };
    const label = { textContent: "USER" };

    const feedback = {
      hidden: true,
      textContent: "",
    };

    const form = {
      action: `/api/admin/users/${owner.id}/role`,
      dataset: { currentRole: "USER" },
      closest(selector) {
        assert.equal(selector, "tr");
        return {
          querySelector(innerSelector) {
            assert.equal(innerSelector, ".role-label");
            return label;
          },
        };
      },

      elements: {
        namedItem(name) {
          assert.equal(name, "role");
          return select;
        },
      },

      querySelector(selector) {
        return {
          'button[type="submit"]': button,
          ".role-feedback": feedback,
          ".role-label": label,
        }[selector] ?? null;
      },

      addEventListener(event, callback) {
        handlers.set(event, callback);
      },
    };

    let successful = true;

    const browser = {
      async fetch(url, options) {
        requests.push({ url, options });

        return {
          ok: successful,

          async json() {
            return successful
              ? { id: owner.id, role: "TECH" }
              : { error: "Modification refusée" };
          },
        };
      },
    };

    const roleScript = Array.from(
      response.text.matchAll(/<script>(.*?)<\/script>/gs),
      (match) => match[1]
    ).find((content) =>
      content.includes('document.querySelectorAll(".role-form")')
    );

    assert.ok(roleScript, "Script de gestion des rôles introuvable");

    runInNewContext(roleScript, {
      document: {
        querySelectorAll(selector) {
          assert.equal(selector, ".role-form");
          return [form];
        },
      },
      window: browser,
    });

    const submit = handlers.get("submit");

    assert.equal(typeof submit, "function");

    await submit({
      preventDefault() {},
    });

    assert.equal(requests[0].url, form.action);
    assert.equal(requests[0].options.method, "PATCH");
    assert.equal(
      requests[0].options.credentials,
      "same-origin"
    );
    assert.equal(
      JSON.parse(requests[0].options.body).role,
      "TECH"
    );

    assert.equal(label.textContent, "TECH");
    assert.equal(form.dataset.currentRole, "TECH");
    assert.equal(button.disabled, false);
    assert.equal(feedback.hidden, false);

    successful = false;
    select.value = "ADMIN";

    await submit({
      preventDefault() {},
    });

    assert.equal(select.value, "TECH");
    assert.equal(label.textContent, "TECH");
    assert.equal(feedback.textContent, "Modification refusée");
    assert.equal(button.disabled, false);
  });
});

test("Le tableau de bord réserve l'administration aux ADMIN", async () => {
  await withFixture(async ({ admin, tech, owner }) => {
    const adminPage = await getDashboard(admin);

    assert.equal(adminPage.status, 200);
    assert.match(
      adminPage.text,
      /href="\/admin\/users"/
    );

    for (const user of [tech, owner]) {
      const response = await getDashboard(user);

      assert.equal(response.status, 200);
      assert.doesNotMatch(
        response.text,
        /href="\/admin\/users"/
      );
    }
  });
});

test("La suppression est proposée pour les autres comptes uniquement", async () => {
  await withFixture(async ({ admin, owner }) => {
    const response = await getAdminUsersPage(admin);

    assert.equal(response.status, 200);
    assert.match(response.text, /id="account-count"/);
    assert.match(response.text, /id="admin-feedback"/);

    const adminRow = response.text.match(
      new RegExp(
        `<tr data-user-id="${admin.id}">([\\s\\S]*?)<\\/tr>`
      )
    );

    const ownerRow = response.text.match(
      new RegExp(
        `<tr data-user-id="${owner.id}">([\\s\\S]*?)<\\/tr>`
      )
    );

    assert.ok(adminRow);
    assert.ok(ownerRow);

    assert.doesNotMatch(
      adminRow[1],
      /class="delete-user-form"/
    );

    assert.match(
      ownerRow[1],
      /class="delete-user-form"/
    );

    assert.ok(
      ownerRow[1].includes(
        `action="/api/admin/users/${owner.id}"`
      )
    );

    assert.match(ownerRow[1], /Supprimer le compte/);
  });
});

test("La suppression AJAX gère annulation, erreur et succès", async () => {
  await withFixture(async ({ admin, owner }) => {
    const response = await getAdminUsersPage(admin);

    assert.equal(response.status, 200);

    const scripts = [...response.text.matchAll(
      /<script>([\s\S]*?)<\/script>/g
    )];

    const script = scripts.find((match) =>
      match[1].includes('querySelectorAll(".delete-user-form")')
    );

    assert.ok(script);

    const handlers = new Map();
    const requests = [];

    const button = { disabled: false };
    const feedback = { hidden: true, textContent: "" };
    const globalFeedback = {
      hidden: true,
      textContent: "",
    };
    const count = { textContent: "5" };

    const row = {
      removed: false,
      remove() {
        this.removed = true;
      },
    };

    const form = {
      action: `/api/admin/users/${owner.id}`,
      dataset: { email: owner.email },

      querySelector(selector) {
        return {
          'button[type="submit"]': button,
          ".delete-feedback": feedback,
        }[selector] ?? null;
      },

      closest(selector) {
        assert.equal(selector, "tr");
        return row;
      },

      addEventListener(event, callback) {
        handlers.set(event, callback);
      },
    };

    let confirmed = false;
    let status = 409;

    const browser = {
      Swal: {
        async fire(options) {
          assert.equal(options.icon, "warning");
          assert.equal(options.showCancelButton, true);
          assert.equal(options.confirmButtonText, "Supprimer le compte");
          assert.match(options.text, /irréversible/);
          assert.ok(options.text.includes(owner.email));
          assert.equal("html" in options, false);
          return { isConfirmed: confirmed };
        },
      },

      async fetch(url, options) {
        requests.push({ url, options });

        return {
          ok: status === 204,
          status,

          async json() {
            return {
              error: "Désaffectez les tickets avant de supprimer ce compte",
            };
          },
        };
      },
    };

    runInNewContext(script[1], {
      window: browser,

      document: {
        querySelectorAll(selector) {
          assert.equal(selector, ".delete-user-form");
          return [form];
        },

        querySelector(selector) {
          return {
            "#admin-feedback": globalFeedback,
            "#account-count": count,
          }[selector] ?? null;
        },
      },
    });

    const submit = handlers.get("submit");

    assert.equal(typeof submit, "function");

    // Annulation par l'administrateur.
    await submit({ preventDefault() {} });

    assert.equal(requests.length, 0);
    assert.equal(row.removed, false);

    // Refus métier.
    confirmed = true;

    await submit({ preventDefault() {} });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, form.action);
    assert.equal(requests[0].options.method, "DELETE");
    assert.equal(
      requests[0].options.credentials,
      "same-origin"
    );

    assert.equal(row.removed, false);
    assert.equal(button.disabled, false);
    assert.equal(feedback.hidden, false);
    assert.match(feedback.textContent, /Désaffectez/);

    // Suppression réussie.
    status = 204;

    await submit({ preventDefault() {} });

    assert.equal(requests.length, 2);
    assert.equal(row.removed, true);
    assert.equal(count.textContent, "4");
    assert.equal(button.disabled, false);
    assert.equal(globalFeedback.hidden, false);
    assert.equal(
      globalFeedback.textContent,
      "Compte supprimé."
    );
  });
});


test("La fiche conserve la recherche au retour et à la pagination", async () => {
  await withFixture(async ({ owner, ownAssigned }) => {
    const response = await getTicketDetailAs(
      owner,
      ownAssigned.id,
      { status: "OUVERT", q: "imprimante reseau" }
    );

    assert.equal(response.status, 200);

    const script = Array.from(
      response.text.matchAll(/<script>(.*?)<\/script>/gs),
      (match) => match[1]
    ).find((content) => content.includes('searchParams.getAll("q")'));

    assert.ok(script);

    function executeNavigation(search) {
      const backLink = { href: "/tickets?status=OUVERT" };
      const nextPageLink = {
        href: `/tickets/${ownAssigned.id}?cursor=25&status=OUVERT`,
      };

      const elements = {
        "#back-to-tickets": backLink,
        ".next-page": nextPageLink,
      };

      runInNewContext(script, {
        document: {
          querySelector(selector) {
            return elements[selector] ?? null;
          },
        },
        window: {
          location: {
            search,
            href: `http://localhost/tickets/${ownAssigned.id}${search}`,
          },
        },
        URL,
        URLSearchParams,
      });

      return { backLink, nextPageLink };
    }

    const filtered = executeNavigation(
      "?status=OUVERT&q=imprimante+reseau"
    );

    assert.equal(
      filtered.backLink.href,
      "/tickets?status=OUVERT&q=imprimante+reseau"
    );

    assert.equal(
      filtered.nextPageLink.href,
      `/tickets/${ownAssigned.id}?cursor=25&status=OUVERT&q=imprimante+reseau`
    );

    const emptyQuery = executeNavigation("?q=%20%20");

    assert.equal(emptyQuery.backLink.href, "/tickets?status=OUVERT");

    const invalidQuery = executeNavigation(
      "?q=" + "x".repeat(101)
    );

    assert.equal(
      invalidQuery.backLink.href,
      "/tickets?status=OUVERT"
    );
  });
});
