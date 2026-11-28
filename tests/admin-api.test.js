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
