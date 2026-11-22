import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

test("Prisma persiste un utilisateur avec le rôle USER par défaut", async () => {
  assert.equal(
    process.env.DATABASE_URL,
    "file:/app/prisma/helpjs.test.db",
    "Une base de test isolée est obligatoire"
  );

  const { prisma } = await import("../../src/db.js");
  const email = `test-${randomUUID()}@example.test`;

  try {
    const created = await prisma.user.create({
      data: {
        email,
        passwordHash: "valeur-fictive-reservee-aux-tests",
      },
    });

    const found = await prisma.user.findUnique({
      where: { email },
    });

    assert.equal(found.id, created.id);
    assert.equal(found.email, email);
    assert.equal(found.role, "USER");
    assert.equal(found.disabledAt, null);
    assert.equal(found.anonymizedAt, null);

    await assert.rejects(
      () => prisma.user.create({
        data: {
          email,
          passwordHash: "autre-valeur-fictive",
        },
      }),
      (error) => error.code === "P2002"
    );
  } finally {
    await prisma.user.deleteMany({ where: { email } });
    await prisma.$disconnect();
  }
});
