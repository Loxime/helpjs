import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import request from "supertest";
import { io as createClient } from "socket.io-client";

import { app } from "../src/app.js";
import { prisma } from "../src/db.js";
import { signToken } from "../src/services/auth.service.js";
import { createRealtimeServer } from "../src/realtime/socket.js";

assert.equal(
  process.env.DATABASE_URL,
  "file:/app/prisma/helpjs.test.db"
);

const allowedOrigin = process.env.APP_ORIGIN
  ?? `http://localhost:${process.env.PORT ?? "3000"}`;

let httpServer;
let io;

after(async () => {
  app.set("realtime", undefined);

  if (io) {
    await new Promise((resolve) => io.close(resolve));
  }

  await prisma.$disconnect();
});

async function withUsers(roles, callback) {
  const users = [];

  try {
    for (const role of roles) {
      users.push(await prisma.user.create({
        data: {
          email: `admin-api-${randomUUID()}@example.test`,
          passwordHash: "hash-fictif",
          role,
        },
      }));
    }

    await callback(users);
  } finally {
    await prisma.user.deleteMany({
      where: {
        id: { in: users.map((user) => user.id) },
      },
    });
  }
}

function getUsers(user) {
  const call = request(app).get("/api/admin/users");

  return user
    ? call.set("Cookie", `token=${signToken(user)}`)
    : call;
}

function patchRole(user, id, body) {
  const call = request(app)
    .patch(`/api/admin/users/${id}/role`)
    .set("Origin", allowedOrigin)
    .send(body);

  return user
    ? call.set("Cookie", `token=${signToken(user)}`)
    : call;
}

test("ADMIN API : authentification obligatoire", async () => {
  const list = await getUsers(null);
  const update = await patchRole(null, 1, { role: "TECH" });

  assert.equal(list.status, 401);
  assert.equal(update.status, 401);
});

test("ADMIN API : USER et TECH sont refusés", async () => {
  await withUsers(["USER", "TECH"], async ([owner, tech]) => {
    for (const actor of [owner, tech]) {
      const list = await getUsers(actor);

      const update = await patchRole(
        actor,
        owner.id,
        { role: "ADMIN" }
      );

      assert.equal(list.status, 403);
      assert.equal(update.status, 403);
    }
  });
});

test("ADMIN API : liste triée sans mots de passe", async () => {
  await withUsers(["ADMIN", "USER", "TECH"], async ([admin, owner, tech]) => {
    const response = await getUsers(admin);

    assert.equal(response.status, 200);
    assert.ok(Array.isArray(response.body));

    for (const user of [admin, owner, tech]) {
      assert.ok(response.body.some((entry) => entry.id === user.id));
    }

    assert.ok(response.body.every((entry) => (
      !("passwordHash" in entry)
      && Object.keys(entry).sort().join(",") === "email,id,role"
    )));

    const emails = response.body.map((user) => user.email);

    assert.deepEqual(emails, [...emails].sort());
  });
});

test("ADMIN API : modification du rôle persistée", async () => {
  await withUsers(["ADMIN", "USER"], async ([admin, target]) => {
    const response = await patchRole(
      admin,
      target.id,
      { role: "TECH" }
    );

    assert.equal(response.status, 200);

    assert.deepEqual(response.body, {
      id: target.id,
      email: target.email,
      role: "TECH",
    });

    const persisted = await prisma.user.findUnique({
      where: { id: target.id },
    });

    assert.equal(persisted.role, "TECH");
  });
});

test("ADMIN API : un rôle JWT falsifié est sans effet", async () => {
  await withUsers(["USER", "USER"], async ([actor, target]) => {
    const forged = { ...actor, role: "ADMIN" };

    assert.equal((await getUsers(forged)).status, 403);

    assert.equal(
      (await patchRole(forged, target.id, {
        role: "ADMIN",
      })).status,
      403
    );
  });
});

test("ADMIN API : validation stricte des paramètres", async () => {
  await withUsers(["ADMIN", "USER"], async ([admin, target]) => {
    for (const id of ["0", "-1", "abc", "2147483648"]) {
      const response = await patchRole(
        admin,
        id,
        { role: "TECH" }
      );

      assert.equal(response.status, 400);
    }

    for (const body of [
      { role: "ROOT" },
      { role: "" },
      {},
      { role: "TECH", isAdmin: true },
    ]) {
      const response = await patchRole(
        admin,
        target.id,
        body
      );

      assert.equal(response.status, 400);
    }
  });
});

test("ADMIN API : modification de son propre rôle interdite", async () => {
  await withUsers(["ADMIN"], async ([admin]) => {
    const response = await patchRole(
      admin,
      admin.id,
      { role: "USER" }
    );

    assert.equal(response.status, 409);
  });
});

test("ADMIN API : compte absent ou désactivé refusé", async () => {
  await withUsers(["ADMIN", "USER"], async ([admin, target]) => {
    await prisma.user.update({
      where: { id: target.id },
      data: { disabledAt: new Date() },
    });

    assert.equal(
      (await patchRole(admin, target.id, {
        role: "TECH",
      })).status,
      404
    );

    assert.equal(
      (await patchRole(admin, 2147483647, {
        role: "TECH",
      })).status,
      404
    );
  });
});

test("ADMIN API : un TECH assigné ne peut être rétrogradé", async () => {
  await withUsers(["ADMIN", "TECH"], async ([admin, tech]) => {
    const ticket = await prisma.ticket.create({
      data: {
        title: "Incident assigné",
        description: "Ticket à conserver pendant le changement",
        authorId: admin.id,
        technicianId: tech.id,
      },
    });

    try {
      const response = await patchRole(
        admin,
        tech.id,
        { role: "USER" }
      );

      assert.equal(response.status, 409);
    } finally {
      await prisma.ticket.delete({
        where: { id: ticket.id },
      });
    }
  });
});

test("ADMIN API : changer un rôle révoque le socket connecté", async () => {
  await withUsers(["ADMIN", "TECH"], async ([admin, tech]) => {
    httpServer = createServer(app);
    io = createRealtimeServer(httpServer);
    app.set("realtime", io);

    await new Promise((resolve, reject) => {
      httpServer.once("error", reject);

      httpServer.listen(0, "127.0.0.1", () => {
        httpServer.off("error", reject);
        resolve();
      });
    });

    const port = httpServer.address().port;

    const client = createClient(`http://127.0.0.1:${port}`, {
      autoConnect: false,
      forceNew: true,
      reconnection: false,
      timeout: 2000,
      transports: ["websocket"],
      extraHeaders: {
        Origin: allowedOrigin,
        Cookie: `token=${signToken(tech)}`,
      },
    });

    try {
      await new Promise((resolve, reject) => {
        client.once("connect", resolve);
        client.once("connect_error", reject);
        client.connect();
      });

      const socketId = client.id;

      assert.ok(
        io.sockets.sockets.get(socketId).rooms.has("staff")
      );

      const disconnected = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error("Socket non révoqué"));
        }, 2000);

        client.once("disconnect", (reason) => {
          clearTimeout(timer);
          resolve(reason);
        });
      });

      const [response, reason] = await Promise.all([
        patchRole(admin, tech.id, { role: "USER" }),
        disconnected,
      ]);

      assert.equal(response.status, 200);
      assert.equal(response.body.role, "USER");
      assert.equal(reason, "io server disconnect");
      assert.equal(io.sockets.sockets.has(socketId), false);
    } finally {
      client.disconnect();
    }
  });
});

function deleteUserAs(actor, id) {
  const call = request(app)
    .delete(`/api/admin/users/${id}`)
    .set("Origin", allowedOrigin);

  return actor
    ? call.set("Cookie", `token=${signToken(actor)}`)
    : call;
}

test("ADMIN DELETE : authentification obligatoire", async () => {
  const response = await deleteUserAs(null, 1);

  assert.equal(response.status, 401);
});

test("ADMIN DELETE : USER, TECH et rôle JWT falsifié sont refusés", async () => {
  await withUsers(
    ["USER", "TECH", "USER"],
    async ([owner, tech, target]) => {
      for (const actor of [
        owner,
        tech,
        { ...owner, role: "ADMIN" },
      ]) {
        const response = await deleteUserAs(actor, target.id);

        assert.equal(response.status, 403);
      }

      const stored = await prisma.user.findUnique({
        where: { id: target.id },
      });

      assert.equal(stored.anonymizedAt, null);
    }
  );
});

test("ADMIN DELETE : anonymisation HTTP 204 et conservation des données", async () => {
  await withUsers(
    ["ADMIN", "USER"],
    async ([admin, target]) => {
      const ticket = await prisma.ticket.create({
        data: {
          title: "Ticket à conserver",
          description: "Vérification suppression administrative",
          authorId: target.id,
        },
      });

      try {
        const comment = await prisma.comment.create({
          data: {
            content: "Commentaire à conserver",
            ticketId: ticket.id,
            authorId: target.id,
          },
        });

        const response = await deleteUserAs(admin, target.id);

        assert.equal(response.status, 204);
        assert.equal(response.text ?? "", "");

        const stored = await prisma.user.findUnique({
          where: { id: target.id },
        });

        assert.ok(stored);
        assert.ok(stored.disabledAt);
        assert.ok(stored.anonymizedAt);
        assert.notEqual(stored.email, target.email);

        const persistedTicket = await prisma.ticket.findUnique({
          where: { id: ticket.id },
        });

        const persistedComment = await prisma.comment.findUnique({
          where: { id: comment.id },
        });

        assert.equal(persistedTicket.authorId, target.id);
        assert.equal(persistedComment.authorId, target.id);

        const listing = await getUsers(admin);

        assert.equal(listing.status, 200);
        assert.equal(
          listing.body.some((user) => user.id === target.id),
          false
        );

        // Le JWT émis avant suppression ne donne plus accès à l'API.
        const revoked = await getUsers(target);

        assert.equal(revoked.status, 401);
      } finally {
        await prisma.ticket.delete({
          where: { id: ticket.id },
        });
      }
    }
  );
});

test("ADMIN DELETE : suppression de son propre compte interdite", async () => {
  await withUsers(["ADMIN"], async ([admin]) => {
    const response = await deleteUserAs(admin, admin.id);

    assert.equal(response.status, 409);

    const stored = await prisma.user.findUnique({
      where: { id: admin.id },
    });

    assert.equal(stored.anonymizedAt, null);
  });
});

test("ADMIN DELETE : identifiants invalides refusés", async () => {
  await withUsers(["ADMIN"], async ([admin]) => {
    for (const id of ["0", "-1", "abc", "2147483648"]) {
      const response = await deleteUserAs(admin, id);

      assert.equal(response.status, 400);
    }
  });
});

test("ADMIN DELETE : compte absent ou déjà supprimé", async () => {
  await withUsers(
    ["ADMIN", "USER"],
    async ([admin, target]) => {
      const missing = await deleteUserAs(admin, 2147483647);

      assert.equal(missing.status, 404);

      const first = await deleteUserAs(admin, target.id);
      const second = await deleteUserAs(admin, target.id);

      assert.equal(first.status, 204);
      assert.equal(second.status, 404);
    }
  );
});

test("ADMIN DELETE : un TECH assigné ne peut être supprimé", async () => {
  await withUsers(
    ["ADMIN", "TECH"],
    async ([admin, tech]) => {
      const ticket = await prisma.ticket.create({
        data: {
          title: "Ticket encore assigné",
          description: "Vérification du conflit de suppression",
          authorId: admin.id,
          technicianId: tech.id,
        },
      });

      try {
        const response = await deleteUserAs(admin, tech.id);

        assert.equal(response.status, 409);

        const stored = await prisma.user.findUnique({
          where: { id: tech.id },
        });

        assert.equal(stored.anonymizedAt, null);
      } finally {
        await prisma.ticket.delete({
          where: { id: ticket.id },
        });
      }
    }
  );
});

test("ADMIN DELETE : les sessions Socket.IO du compte sont révoquées", async () => {
  await withUsers(
    ["ADMIN", "TECH"],
    async ([admin, tech]) => {
      const server = createServer(app);
      const realtime = createRealtimeServer(server);
      const previousRealtime = app.get("realtime");

      app.set("realtime", realtime);

      let client;

      try {
        await new Promise((resolve, reject) => {
          server.once("error", reject);

          server.listen(0, "127.0.0.1", () => {
            server.off("error", reject);
            resolve();
          });
        });

        const port = server.address().port;

        client = createClient(`http://127.0.0.1:${port}`, {
          autoConnect: false,
          forceNew: true,
          reconnection: false,
          timeout: 2000,
          transports: ["websocket"],
          extraHeaders: {
            Origin: allowedOrigin,
            Cookie: `token=${signToken(tech)}`,
          },
        });

        await new Promise((resolve, reject) => {
          client.once("connect", resolve);
          client.once("connect_error", reject);
          client.connect();
        });

        const socketId = client.id;
        const socket = realtime.sockets.sockets.get(socketId);

        assert.ok(socket);
        assert.ok(socket.rooms.has(`user:${tech.id}`));
        assert.ok(socket.rooms.has("staff"));

        const disconnected = new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new Error("Session Socket.IO non révoquée"));
          }, 2000);

          client.once("disconnect", (reason) => {
            clearTimeout(timer);
            resolve(reason);
          });
        });

        const [response, reason] = await Promise.all([
          deleteUserAs(admin, tech.id),
          disconnected,
        ]);

        assert.equal(response.status, 204);
        assert.equal(reason, "io server disconnect");
        assert.equal(
          realtime.sockets.sockets.has(socketId),
          false
        );
      } finally {
        client?.disconnect();
        app.set("realtime", previousRealtime);

        await new Promise((resolve) => {
          realtime.close(resolve);
        });
      }
    }
  );
});
