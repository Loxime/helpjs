import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

assert.equal(
  process.env.DATABASE_URL,
  "file:/app/prisma/helpjs.test.db",
  "Une base SQLite de test isolée est obligatoire"
);

const { prisma } = await import("../../src/db.js");
const { findActiveUserById } = await import(
  "../../src/services/users.service.js"
);

after(async () => {
  await prisma.$disconnect();
});

async function withTestUser(callback) {
  const user = await prisma.user.create({
    data: {
      email: `test-${randomUUID()}@example.test`,
      passwordHash: "hash-fictif-reserve-aux-tests",
    },
  });

  try {
    await callback(user);
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
}

test("Un utilisateur actif peut être retrouvé", async () => {
  await withTestUser(async (user) => {
    const found = await findActiveUserById(user.id);

    assert.deepEqual(found, {
      id: user.id,
      email: user.email,
      role: "USER",
    });

    assert.equal("passwordHash" in found, false);
  });
});

test("Un utilisateur désactivé est refusé", async () => {
  await withTestUser(async (user) => {
    await prisma.user.update({
      where: { id: user.id },
      data: { disabledAt: new Date() },
    });

    const found = await findActiveUserById(user.id);

    assert.equal(found, null);
  });
});

test("Un utilisateur anonymisé est refusé", async () => {
  await withTestUser(async (user) => {
    await prisma.user.update({
      where: { id: user.id },
      data: { anonymizedAt: new Date() },
    });

    const found = await findActiveUserById(user.id);

    assert.equal(found, null);
  });
});

test("Un utilisateur inexistant retourne null", async () => {
  const found = await findActiveUserById(-1);

  assert.equal(found, null);
});
