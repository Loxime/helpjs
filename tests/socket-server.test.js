import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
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
let baseUrl;

before(async () => {
  httpServer = createServer(app);
  io = createRealtimeServer(httpServer);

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
