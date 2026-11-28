import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { prisma } from "../src/db.js";
import { signToken } from "../src/services/auth.service.js";
import { authenticateSocket } from "../src/realtime/auth.js";

assert.equal(
  process.env.DATABASE_URL,
  "file:/app/prisma/helpjs.test.db"
);

after(async () => {
  await prisma.$disconnect();
});

const allowedOrigin = process.env.APP_ORIGIN
  ?? `http://localhost:${process.env.PORT ?? "3000"}`;

async function withUser(callback) {
  const user = await prisma.user.create({
    data: {
      email: `socket-${randomUUID()}@example.test`,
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

function createSocket(token, origin = allowedOrigin) {
  return {
    handshake: {
      headers: { origin },
    },
    request: {
      cookies: token === undefined ? {} : { token },
    },
    data: {},
  };
}

test("Socket : accepte un JWT valide associé à un compte actif", async () => {
  await withUser(async (user) => {
    const socket = createSocket(signToken(user));

    const authenticated = await authenticateSocket(socket);

    assert.equal(authenticated.id, user.id);
    assert.equal(authenticated.email, user.email);
    assert.equal(authenticated.role, "USER");
    assert.deepEqual(socket.data.user, authenticated);
    assert.equal("passwordHash" in authenticated, false);
  });
});

test("Socket : recharge le rôle depuis la base", async () => {
  await withUser(async (user) => {
    const token = signToken({
      id: user.id,
      email: user.email,
      role: "ADMIN",
    });

    const authenticated = await authenticateSocket(
      createSocket(token)
    );

    assert.equal(authenticated.role, "USER");
  });
});

test("Socket : refuse une connexion sans cookie JWT", async () => {
  await assert.rejects(
    authenticateSocket(createSocket(undefined)),
    /Connexion refusée/
  );
});

test("Socket : refuse un JWT invalide", async () => {
  await assert.rejects(
    authenticateSocket(createSocket("invalid-token")),
    /Connexion refusée/
  );
});

test("Socket : refuse une origine inconnue ou absente", async () => {
  await withUser(async (user) => {
    const token = signToken(user);

    const maliciousSocket = createSocket(
      token,
      "https://evil.example"
    );

    await assert.rejects(
      authenticateSocket(maliciousSocket),
      /Connexion refusée/
    );

    const missingOriginSocket = createSocket(token);
    delete missingOriginSocket.handshake.headers.origin;

    await assert.rejects(
      authenticateSocket(missingOriginSocket),
      /Connexion refusée/
    );
  });
});

test("Socket : refuse un compte désactivé", async () => {
  await withUser(async (user) => {
    const token = signToken(user);

    await prisma.user.update({
      where: { id: user.id },
      data: { disabledAt: new Date() },
    });

    await assert.rejects(
      authenticateSocket(createSocket(token)),
      /Connexion refusée/
    );
  });
});

test("Socket : refuse un compte anonymisé", async () => {
  await withUser(async (user) => {
    const token = signToken(user);

    await prisma.user.update({
      where: { id: user.id },
      data: { anonymizedAt: new Date() },
    });

    await assert.rejects(
      authenticateSocket(createSocket(token)),
      /Connexion refusée/
    );
  });
});

test("Socket : refuse un identifiant JWT invalide", async () => {
  const token = signToken({
    id: "invalid-id",
    email: "invalid@example.test",
    role: "ADMIN",
  });

  await assert.rejects(
    authenticateSocket(createSocket(token)),
    /Connexion refusée/
  );
});
