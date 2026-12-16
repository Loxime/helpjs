import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { io as createClient } from "socket.io-client";
import request from "supertest";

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
let baseUrl;

before(async () => {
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

  baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
});

after(async () => {
  app.set("realtime", undefined);
  if (io) {
    await new Promise((resolve) => io.close(resolve));
  }

  await prisma.$disconnect();
});

async function withUser(callback) {
  const user = await prisma.user.create({
    data: {
      email: `socket-real-${randomUUID()}@example.test`,
      passwordHash: "hash-fictif",
      role: "USER",
    },
  });

  try {
    await callback(user);
  } finally {
    await prisma.user.delete({
      where: { id: user.id },
    });
  }
}

function clientFor(
  token,
  origin = allowedOrigin,
  transport = "websocket"
) {
  const extraHeaders = {};

  if (origin !== null) {
    extraHeaders.Origin = origin;
  }

  if (token !== null) {
    extraHeaders.Cookie = `token=${token}`;
  }

  return createClient(baseUrl, {
    autoConnect: false,
    reconnection: false,
    forceNew: true,
    timeout: 2000,
    transports: [transport],
    extraHeaders,
  });
}

function connect(client) {
  return new Promise((resolve, reject) => {
    function cleanup() {
      client.off("connect", connected);
      client.off("connect_error", failed);
    }

    function connected() {
      cleanup();
      resolve();
    }

    function failed(error) {
      cleanup();
      reject(error);
    }

    client.once("connect", connected);
    client.once("connect_error", failed);
    client.connect();
  });
}

async function expectRejected(client, expectedMessage = null) {
  try {
    await assert.rejects(connect(client), (error) => {
      if (expectedMessage) {
        assert.match(error.message, expectedMessage);
      }

      return true;
    });

    assert.equal(client.connected, false);
  } finally {
    client.disconnect();
  }
}

test("Socket réel : connexion WebSocket avec JWT valide", async () => {
  await withUser(async (user) => {
    const client = clientFor(signToken(user));

    try {
      await connect(client);

      const serverSocket = io.sockets.sockets.get(client.id);

      assert.ok(serverSocket);
      assert.deepEqual(serverSocket.data.user, {
        id: user.id,
        email: user.email,
        role: user.role,
      });
    } finally {
      client.disconnect();
    }
  });
});

test("Socket réel : connexion HTTP polling authentifiée", async () => {
  await withUser(async (user) => {
    const client = clientFor(
      signToken(user),
      allowedOrigin,
      "polling"
    );

    try {
      await connect(client);

      assert.equal(client.connected, true);

      const serverSocket = io.sockets.sockets.get(client.id);

      assert.ok(serverSocket);
      assert.equal(serverSocket.data.user.id, user.id);
      assert.equal(serverSocket.conn.transport.name, "polling");
    } finally {
      client.disconnect();
    }
  });
});

test("Socket réel : un rôle falsifié dans le JWT est ignoré", async () => {
  await withUser(async (user) => {
    const token = signToken({
      id: user.id,
      email: user.email,
      role: "ADMIN",
    });

    const client = clientFor(token);

    try {
      await connect(client);

      const serverSocket = io.sockets.sockets.get(client.id);

      assert.equal(serverSocket.data.user.role, "USER");
    } finally {
      client.disconnect();
    }
  });
});

test("Socket réel : connexion sans JWT refusée", async () => {
  await expectRejected(
    clientFor(null),
    /Connexion refusée/
  );
});

test("Socket réel : JWT invalide refusé", async () => {
  await expectRejected(
    clientFor("invalid-token"),
    /Connexion refusée/
  );
});

test("Socket réel : origine externe refusée", async () => {
  await withUser(async (user) => {
    await expectRejected(
      clientFor(signToken(user), "https://evil.example")
    );
  });
});

test("Socket réel : origine absente refusée", async () => {
  await withUser(async (user) => {
    await expectRejected(
      clientFor(signToken(user), null)
    );
  });
});

test("Socket réel : compte désactivé refusé", async () => {
  await withUser(async (user) => {
    const token = signToken(user);

    await prisma.user.update({
      where: { id: user.id },
      data: { disabledAt: new Date() },
    });

    await expectRejected(
      clientFor(token),
      /Connexion refusée/
    );
  });
});

test("Socket réel : compte anonymisé refusé", async () => {
  await withUser(async (user) => {
    const token = signToken(user);

    await prisma.user.update({
      where: { id: user.id },
      data: { anonymizedAt: new Date() },
    });

    await expectRejected(
      clientFor(token),
      /Connexion refusée/
    );
  });
});

async function withTicket(author, callback) {
  const ticket = await prisma.ticket.create({
    data: {
      title: `Incident Socket ${randomUUID()}`,
      description: "Ticket de test des salons Socket.IO",
      authorId: author.id,
    },
  });

  try {
    await callback(ticket);
  } finally {
    await prisma.ticket.delete({
      where: { id: ticket.id },
    });
  }
}

async function joinTicket(client, ticketId) {
  return client.timeout(1500).emitWithAck(
    "ticket:join",
    { ticketId }
  );
}

test("Socket : USER rejoint uniquement son salon personnel", async () => {
  await withUser(async (user) => {
    const client = clientFor(signToken(user));

    try {
      await connect(client);

      const socket = io.sockets.sockets.get(client.id);

      assert.ok(socket.rooms.has(`user:${user.id}`));
      assert.equal(socket.rooms.has("staff"), false);
    } finally {
      client.disconnect();
    }
  });
});

test("Socket : TECH et ADMIN rejoignent le salon staff", async () => {
  for (const role of ["TECH", "ADMIN"]) {
    await withUser(async (user) => {
      await prisma.user.update({
        where: { id: user.id },
        data: { role },
      });

      const client = clientFor(signToken({
        ...user,
        role,
      }));

      try {
        await connect(client);

        const socket = io.sockets.sockets.get(client.id);

        assert.ok(socket.rooms.has("staff"));
        assert.ok(socket.rooms.has(`user:${user.id}`));
      } finally {
        client.disconnect();
      }
    });
  }
});

test("Socket : USER peut rejoindre le salon de son ticket", async () => {
  await withUser(async (user) => {
    await withTicket(user, async (ticket) => {
      const client = clientFor(signToken(user));

      try {
        await connect(client);

        assert.deepEqual(
          await joinTicket(client, ticket.id),
          { ok: true }
        );

        const socket = io.sockets.sockets.get(client.id);

        assert.ok(socket.rooms.has(`ticket:${ticket.id}`));
      } finally {
        client.disconnect();
      }
    });
  });
});

test("Socket : USER ne rejoint pas le ticket d'autrui même avec un rôle JWT falsifié", async () => {
  await withUser(async (owner) => {
    await withUser(async (other) => {
      await withTicket(other, async (ticket) => {
        const client = clientFor(signToken({
          ...owner,
          role: "ADMIN",
        }));

        try {
          await connect(client);

          assert.deepEqual(
            await joinTicket(client, ticket.id),
            { ok: false, error: "Ticket introuvable" }
          );

          const socket = io.sockets.sockets.get(client.id);

          assert.equal(
            socket.rooms.has(`ticket:${ticket.id}`),
            false
          );
        } finally {
          client.disconnect();
        }
      });
    });
  });
});

test("Socket : TECH et ADMIN peuvent rejoindre un ticket d'autrui", async () => {
  await withUser(async (owner) => {
    await withTicket(owner, async (ticket) => {
      for (const role of ["TECH", "ADMIN"]) {
        await withUser(async (staff) => {
          await prisma.user.update({
            where: { id: staff.id },
            data: { role },
          });

          const client = clientFor(signToken({
            ...staff,
            role,
          }));

          try {
            await connect(client);

            assert.deepEqual(
              await joinTicket(client, ticket.id),
              { ok: true }
            );

            const socket = io.sockets.sockets.get(client.id);

            assert.ok(socket.rooms.has(`ticket:${ticket.id}`));
          } finally {
            client.disconnect();
          }
        });
      }
    });
  });
});

test("Socket : refuse les identifiants invalides et les tickets inexistants", async () => {
  await withUser(async (user) => {
    const client = clientFor(signToken(user));

    try {
      await connect(client);

      for (const ticketId of [
        "12",
        -1,
        0,
        1.5,
        null,
      ]) {
        const result = await joinTicket(client, ticketId);

        assert.deepEqual(result, {
          ok: false,
          error: "Données invalides",
        });
      }

      const missing = await joinTicket(client, 2147483647);

      assert.deepEqual(missing, {
        ok: false,
        error: "Ticket introuvable",
      });
    } finally {
      client.disconnect();
    }
  });
});

function createTicketViaApi(user) {
  return request(app)
    .post("/api/tickets")
    .set("Origin", allowedOrigin)
    .set("Cookie", `token=${signToken(user)}`)
    .send({
      title: "Incident temps réel",
      description: "Incident créé pour tester les notifications.",
      priority: "HAUTE",
    });
}

function waitForNewTicket(client) {
  return new Promise((resolve, reject) => {
    const onTicket = (ticket) => {
      clearTimeout(timer);
      resolve(ticket);
    };

    const timer = setTimeout(() => {
      client.off("ticket:created", onTicket);
      reject(new Error("Notification non reçue"));
    }, 1500);

    client.once("ticket:created", onTicket);
  });
}

test("Socket : TECH et ADMIN reçoivent les nouveaux tickets", async () => {
  await withUser(async (owner) => {
    await withUser(async (tech) => {
      await withUser(async (admin) => {
        await prisma.user.update({
          where: { id: tech.id },
          data: { role: "TECH" },
        });

        await prisma.user.update({
          where: { id: admin.id },
          data: { role: "ADMIN" },
        });

        const technicianClient = clientFor(
          signToken({ ...tech, role: "TECH" })
        );

        const administratorClient = clientFor(
          signToken({ ...admin, role: "ADMIN" })
        );

        let createdTicketId;

        try {
          await Promise.all([
            connect(technicianClient),
            connect(administratorClient),
          ]);

          const technicianEvent = waitForNewTicket(technicianClient);
          const administratorEvent = waitForNewTicket(administratorClient);

          const response = await createTicketViaApi(owner);
          createdTicketId = response.body.id;

          assert.equal(response.status, 201);

          const [first, second] = await Promise.all([
            technicianEvent,
            administratorEvent,
          ]);

          for (const event of [first, second]) {
            assert.equal(event.id, response.body.id);
            assert.equal(event.title, response.body.title);
            assert.equal(event.priority, "HAUTE");
            assert.equal(event.status, "OUVERT");
            assert.equal(event.createdAt, response.body.createdAt);
            assert.equal("passwordHash" in event, false);
            assert.equal("description" in event, false);
          }
        } finally {
          technicianClient.disconnect();
          administratorClient.disconnect();

          if (createdTicketId) {
            await prisma.ticket.delete({
              where: { id: createdTicketId },
            });
          }
        }
      });
    });
  });
});

test("Socket : USER ne reçoit pas les notifications réservées au staff", async () => {
  await withUser(async (owner) => {
    await withUser(async (other) => {
      const client = clientFor(signToken({
        ...other,
        role: "ADMIN",
      }));

      const received = [];
      let createdTicketId;

      try {
        await connect(client);

        client.on("ticket:created", (ticket) => {
          received.push(ticket);
        });

        const response = await createTicketViaApi(owner);
        createdTicketId = response.body.id;

        assert.equal(response.status, 201);

        await new Promise((resolve) => setTimeout(resolve, 100));

        assert.deepEqual(received, []);
      } finally {
        client.disconnect();

        if (createdTicketId) {
          await prisma.ticket.delete({
            where: { id: createdTicketId },
          });
        }
      }
    });
  });
});

test("Socket : un TECH rétrogradé ne reçoit plus les nouveaux tickets", async () => {
  await withUser(async (owner) => {
    await withUser(async (tech) => {
      await prisma.user.update({
        where: { id: tech.id },
        data: { role: "TECH" },
      });

      const client = clientFor(signToken({
        ...tech,
        role: "TECH",
      }));

      const received = [];
      let createdTicketId;

      try {
        await connect(client);

        const socketId = client.id;

        assert.ok(
          io.sockets.sockets.get(socketId).rooms.has("staff")
        );

        client.on("ticket:created", (ticket) => {
          received.push(ticket);
        });

        await prisma.user.update({
          where: { id: tech.id },
          data: { role: "USER" },
        });

        const response = await createTicketViaApi(owner);
        createdTicketId = response.body.id;

        assert.equal(response.status, 201);
        assert.equal(io.sockets.sockets.has(socketId), false);

        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.deepEqual(received, []);
      } finally {
        client.disconnect();

        if (createdTicketId) {
          await prisma.ticket.delete({
            where: { id: createdTicketId },
          });
        }
      }
    });
  });
});

function postCommentAs(user, ticketId, content) {
  return request(app)
    .post(`/api/tickets/${ticketId}/comments`)
    .set("Origin", allowedOrigin)
    .set("Cookie", `token=${signToken(user)}`)
    .send({ content });
}

function waitForComment(client) {
  return new Promise((resolve, reject) => {
    function received(comment) {
      clearTimeout(timer);
      resolve(comment);
    }

    const timer = setTimeout(() => {
      client.off("ticket:commented", received);
      reject(new Error("Commentaire temps réel non reçu"));
    }, 1500);

    client.once("ticket:commented", received);
  });
}

test("Socket : auteur et TECH reçoivent le nouveau commentaire", async () => {
  await withUser(async (owner) => {
    await withUser(async (tech) => {
      await withUser(async (other) => {
        await prisma.user.update({
          where: { id: tech.id },
          data: { role: "TECH" },
        });

        await withTicket(owner, async (ticket) => {
          const ownerClient = clientFor(signToken(owner));
          const techClient = clientFor(signToken({
            ...tech,
            role: "TECH",
          }));
          const otherClient = clientFor(signToken(other));

          const unauthorizedEvents = [];

          try {
            await Promise.all([
              connect(ownerClient),
              connect(techClient),
              connect(otherClient),
            ]);

            assert.deepEqual(
              await joinTicket(ownerClient, ticket.id),
              { ok: true }
            );

            assert.deepEqual(
              await joinTicket(techClient, ticket.id),
              { ok: true }
            );

            assert.deepEqual(
              await joinTicket(otherClient, ticket.id),
              { ok: false, error: "Ticket introuvable" }
            );

            otherClient.on("ticket:commented", (comment) => {
              unauthorizedEvents.push(comment);
            });

            const ownerEvent = waitForComment(ownerClient);
            const techEvent = waitForComment(techClient);

            const response = await postCommentAs(
              owner,
              ticket.id,
              "Le problème persiste."
            );

            assert.equal(response.status, 201);

            const [first, second] = await Promise.all([
              ownerEvent,
              techEvent,
            ]);

            for (const comment of [first, second]) {
              assert.equal(comment.id, response.body.id);
              assert.equal(comment.ticketId, ticket.id);
              assert.equal(comment.authorId, owner.id);
              assert.equal(comment.content, "Le problème persiste.");
              assert.equal(comment.authorEmail, owner.email);
              assert.equal("author" in comment, false);
              assert.equal("passwordHash" in comment, false);
            }

            assert.deepEqual(unauthorizedEvents, []);
          } finally {
            ownerClient.disconnect();
            techClient.disconnect();
            otherClient.disconnect();
          }
        });
      });
    });
  });
});

test("Socket : un ancien TECH perd son accès aux commentaires", async () => {
  await withUser(async (owner) => {
    await withUser(async (tech) => {
      await prisma.user.update({
        where: { id: tech.id },
        data: { role: "TECH" },
      });

      await withTicket(owner, async (ticket) => {
        const client = clientFor(signToken({
          ...tech,
          role: "TECH",
        }));

        const received = [];

        try {
          await connect(client);

          assert.deepEqual(
            await joinTicket(client, ticket.id),
            { ok: true }
          );

          const socketId = client.id;

          client.on("ticket:commented", (comment) => {
            received.push(comment);
          });

          await prisma.user.update({
            where: { id: tech.id },
            data: { role: "USER" },
          });

          const response = await postCommentAs(
            owner,
            ticket.id,
            "Nouvelle information"
          );

          assert.equal(response.status, 201);
          assert.equal(io.sockets.sockets.has(socketId), false);
          assert.deepEqual(received, []);
        } finally {
          client.disconnect();
        }
      });
    });
  });
});

test("Socket : un commentaire invalide ne produit aucun événement", async () => {
  await withUser(async (owner) => {
    await withTicket(owner, async (ticket) => {
      const client = clientFor(signToken(owner));
      const received = [];

      try {
        await connect(client);

        assert.deepEqual(
          await joinTicket(client, ticket.id),
          { ok: true }
        );

        client.on("ticket:commented", (comment) => {
          received.push(comment);
        });

        const response = await postCommentAs(
          owner,
          ticket.id,
          ""
        );

        assert.equal(response.status, 400);

        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.deepEqual(received, []);
      } finally {
        client.disconnect();
      }
    });
  });
});

function changeStatusViaApi(user, ticketId, status) {
  return request(app)
    .patch(`/api/tickets/${ticketId}/status`)
    .set("Origin", allowedOrigin)
    .set("Cookie", `token=${signToken(user)}`)
    .send({ status });
}

function waitForStatusChange(client) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off("ticket:status-changed", received);
      reject(new Error("Changement de statut non reçu"));
    }, 1500);

    function received(event) {
      clearTimeout(timer);
      resolve(event);
    }

    client.once("ticket:status-changed", received);
  });
}

test("Socket : auteur et TECH reçoivent un changement de statut", async () => {
  await withUser(async (owner) => {
    await withUser(async (tech) => {
      await withUser(async (other) => {
        await prisma.user.update({
          where: { id: tech.id },
          data: { role: "TECH" },
        });

        await withTicket(owner, async (ticket) => {
          await prisma.ticket.update({
            where: { id: ticket.id },
            data: {
              technicianId: tech.id,
              status: "EN_COURS",
            },
          });

          const ownerClient = clientFor(signToken(owner));
          const techClient = clientFor(
            signToken({ ...tech, role: "TECH" })
          );
          const otherClient = clientFor(signToken(other));

          const unauthorizedEvents = [];

          try {
            await Promise.all([
              connect(ownerClient),
              connect(techClient),
              connect(otherClient),
            ]);

            assert.deepEqual(
              await joinTicket(ownerClient, ticket.id),
              { ok: true }
            );

            assert.deepEqual(
              await joinTicket(techClient, ticket.id),
              { ok: true }
            );

            assert.deepEqual(
              await joinTicket(otherClient, ticket.id),
              { ok: false, error: "Ticket introuvable" }
            );

            otherClient.on("ticket:status-changed", (event) => {
              unauthorizedEvents.push(event);
            });

            const eventsPromise = Promise.all([
              waitForStatusChange(ownerClient),
              waitForStatusChange(techClient),
            ]);

            const response = await changeStatusViaApi(
              { ...tech, role: "TECH" },
              ticket.id,
              "RESOLU"
            );

            const events = await eventsPromise;

            assert.equal(response.status, 200);
            assert.equal(response.body.status, "RESOLU");

            for (const event of events) {
              assert.deepEqual(event, {
                ticketId: ticket.id,
                status: "RESOLU",
              });
            }

            assert.deepEqual(unauthorizedEvents, []);
          } finally {
            ownerClient.disconnect();
            techClient.disconnect();
            otherClient.disconnect();
          }
        });
      });
    });
  });
});

test("Socket : une transition interdite ne produit aucun événement", async () => {
  await withUser(async (owner) => {
    await withTicket(owner, async (ticket) => {
      const client = clientFor(signToken(owner));
      const received = [];

      try {
        await connect(client);

        assert.deepEqual(
          await joinTicket(client, ticket.id),
          { ok: true }
        );

        client.on("ticket:status-changed", (event) => {
          received.push(event);
        });

        const response = await changeStatusViaApi(
          owner,
          ticket.id,
          "RESOLU"
        );

        assert.equal(response.status, 409);

        await new Promise((resolve) => setTimeout(resolve, 100));

        assert.deepEqual(received, []);
      } finally {
        client.disconnect();
      }
    });
  });
});

test("Socket : un TECH rétrogradé ne reçoit plus les statuts", async () => {
  await withUser(async (owner) => {
    await withUser(async (tech) => {
      await prisma.user.update({
        where: { id: tech.id },
        data: { role: "TECH" },
      });

      await withTicket(owner, async (ticket) => {
        await prisma.ticket.update({
          where: { id: ticket.id },
          data: {
            technicianId: tech.id,
            status: "RESOLU",
          },
        });

        const client = clientFor(
          signToken({ ...tech, role: "TECH" })
        );

        const received = [];

        try {
          await connect(client);

          assert.deepEqual(
            await joinTicket(client, ticket.id),
            { ok: true }
          );

          const socketId = client.id;

          client.on("ticket:status-changed", (event) => {
            received.push(event);
          });

          await prisma.user.update({
            where: { id: tech.id },
            data: { role: "USER" },
          });

          const response = await changeStatusViaApi(
            owner,
            ticket.id,
            "OUVERT"
          );

          assert.equal(response.status, 200);
          assert.equal(response.body.status, "OUVERT");
          assert.equal(io.sockets.sockets.has(socketId), false);
          assert.deepEqual(received, []);
        } finally {
          client.disconnect();
        }
      });
    });
  });
});
