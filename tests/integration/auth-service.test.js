import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import bcrypt from "bcrypt";

import * as auth from "../../src/services/auth.service.js";

assert.equal(
  process.env.DATABASE_URL,
  "file:/app/prisma/helpjs.test.db",
  "La base de test isolée est obligatoire"
);

const { prisma } = await import("../../src/db.js");

const password = "MotDePasseTest123!";

after(async () => {
  await prisma.$disconnect();
});

function uniqueEmail() {
  return `auth-${randomUUID()}@example.test`;
}

async function withUser(callback, overrides = {}) {
  const user = await prisma.user.create({
    data: {
      email: uniqueEmail(),
      passwordHash: await bcrypt.hash(password, 12),
      ...overrides,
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

function isAuthenticationError(error) {
  return error?.status === 401
    && error.message === "Email ou mot de passe incorrect";
}

test("L'inscription crée un compte USER avec un mot de passe haché", async () => {
  const email = uniqueEmail();

  try {
    const created = await auth.register({ email, password });

    assert.equal(created.email, email);
    assert.equal(created.role, "USER");

    const stored = await prisma.user.findUnique({
      where: { email },
    });

    assert.ok(stored);
    assert.notEqual(stored.passwordHash, password);
    assert.equal(
      await bcrypt.compare(password, stored.passwordHash),
      true
    );
  } finally {
    await prisma.user.deleteMany({ where: { email } });
  }
});

test("Un utilisateur actif peut se connecter", async () => {
  await withUser(async (user) => {
    const connected = await auth.login({
      email: user.email,
      password,
    });

    assert.equal(connected.id, user.id);
    assert.equal(connected.role, "USER");
  });
});

test("Un mot de passe incorrect est refusé", async () => {
  await withUser(async (user) => {
    await assert.rejects(
      () => auth.login({
        email: user.email,
        password: "Incorrect123!",
      }),
      isAuthenticationError
    );
  });
});

test("Un compte inexistant ne peut pas se connecter", async () => {
  await assert.rejects(
    () => auth.login({
      email: uniqueEmail(),
      password,
    }),
    isAuthenticationError
  );
});

test("Un compte désactivé ne peut pas se connecter", async () => {
  await withUser(async (user) => {
    await assert.rejects(
      () => auth.login({ email: user.email, password }),
      isAuthenticationError
    );
  }, { disabledAt: new Date() });
});

test("Un compte anonymisé ne peut pas se connecter", async () => {
  await withUser(async (user) => {
    await assert.rejects(
      () => auth.login({ email: user.email, password }),
      isAuthenticationError
    );
  }, { anonymizedAt: new Date() });
});
