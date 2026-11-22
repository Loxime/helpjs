import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import request from "supertest";
import { spawnSync } from "node:child_process";
import express from "express";
import { errorHandler } from "../src/middlewares/errors.js";

import { app } from "../src/app.js";
import { prisma } from "../src/db.js";
import { verifyToken } from "../src/services/auth.service.js";

assert.equal(
  process.env.DATABASE_URL,
  "file:/app/prisma/helpjs.test.db",
  "La base de test isolée est obligatoire"
);

const password = "MotDePasseTest123!";

after(async () => {
  await prisma.$disconnect();
});

function uniqueEmail() {
  return `http-${randomUUID()}@example.test`;
}

async function withUser(callback, data = {}) {
  const user = await prisma.user.create({
    data: {
      email: uniqueEmail(),
      passwordHash: await bcrypt.hash(password, 12),
      ...data,
    },
  });

  try {
    await callback(user);
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
}

test("POST /api/auth/register crée un compte USER", async () => {
  const email = uniqueEmail();

  try {
    const response = await request(app)
      .post("/api/auth/register")
      .set("Origin", "http://127.0.0.1:3000")
      .send({
        email: ` ${email.toUpperCase()} `,
        password,
        role: "ADMIN",
      });

    assert.equal(response.status, 201);
    assert.equal(response.body.email, email);
    assert.equal(response.body.role, "USER");
    assert.equal("passwordHash" in response.body, false);

    const stored = await prisma.user.findUnique({
      where: { email },
    });

    assert.ok(stored);
    assert.equal(
      await bcrypt.compare(password, stored.passwordHash),
      true
    );
  } finally {
    await prisma.user.deleteMany({ where: { email } });
  }
});

test("POST /api/auth/register refuse les données invalides", async () => {
  const cases = [
    {},
    { email: "incorrect", password },
    { email: uniqueEmail(), password: "court" },
    { email: uniqueEmail(), password: 123 },
    { email: uniqueEmail(), password: "é".repeat(37) },
  ];

  for (const body of cases) {
    const response = await request(app)
      .post("/api/auth/register")
      .set("Origin", "http://127.0.0.1:3000")
      .send(body);

    assert.equal(response.status, 400);
    assert.equal(response.body.error, "Données invalides");
  }
});

test("POST /api/auth/register refuse un email existant", async () => {
  await withUser(async (user) => {
    const response = await request(app)
      .post("/api/auth/register")
      .set("Origin", "http://127.0.0.1:3000")
      .send({
        email: user.email,
        password,
      });

    assert.equal(response.status, 409);
    assert.equal(response.body.error, "Email déjà utilisé");
  });
});

test("POST /api/auth/login délivre un cookie JWT sécurisé", async () => {
  await withUser(async (user) => {
    const response = await request(app)
      .post("/api/auth/login")
      .set("Origin", "http://127.0.0.1:3000")
      .send({
        email: user.email.toUpperCase(),
        password,
      });

    assert.equal(response.status, 200);
    assert.equal(response.body.id, user.id);
    assert.equal(response.body.role, "USER");
    assert.equal("passwordHash" in response.body, false);

    const cookie = response.headers["set-cookie"]?.[0];

    assert.ok(cookie);
    assert.match(cookie, /^token=/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    assert.match(cookie, /Max-Age=7200/i);

    const token = cookie.split(";")[0].split("=")[1];
    const payload = verifyToken(token);

    assert.equal(payload.id, user.id);
  });
});

test("POST /api/auth/login refuse les identifiants incorrects", async () => {
  await withUser(async (user) => {
    const cases = [
      { email: user.email, password: "Incorrect123!" },
      { email: uniqueEmail(), password },
    ];

    for (const credentials of cases) {
      const response = await request(app)
        .post("/api/auth/login")
      .set("Origin", "http://127.0.0.1:3000")
        .send(credentials);

      assert.equal(response.status, 401);
      assert.equal(
        response.body.error,
        "Email ou mot de passe incorrect"
      );
    }
  });
});

test("POST /api/auth/login refuse les données malformées", async () => {
  const response = await request(app)
    .post("/api/auth/login")
      .set("Origin", "http://127.0.0.1:3000")
    .send({ email: "incorrect" });

  assert.equal(response.status, 400);
  assert.equal(response.body.error, "Données invalides");
});

test("POST /api/auth/login refuse les comptes inactifs", async () => {
  for (const data of [
    { disabledAt: new Date() },
    { anonymizedAt: new Date() },
  ]) {
    await withUser(async (user) => {
      const response = await request(app)
        .post("/api/auth/login")
      .set("Origin", "http://127.0.0.1:3000")
        .send({ email: user.email, password });

      assert.equal(response.status, 401);
    }, data);
  }
});

test("POST /api/auth/logout supprime le cookie", async () => {
  const response = await request(app)
    .post("/api/auth/logout")
      .set("Origin", "http://127.0.0.1:3000");

  assert.equal(response.status, 204);

  const cookie = response.headers["set-cookie"]?.[0];

  assert.ok(cookie);
  assert.match(cookie, /^token=;/);
});

async function createIsolatedAuthApp() {
  const { createAuthRouter } = await import(
    "../src/routes/auth.routes.js"
  );

  const isolatedApp = express();

  isolatedApp.use(express.json());
  isolatedApp.use("/api/auth", createAuthRouter());
  isolatedApp.use(errorHandler);

  return isolatedApp;
}

async function verifyRateLimit(path) {
  const isolatedApp = await createIsolatedAuthApp();

  for (let attempt = 1; attempt <= 10; attempt++) {
    const response = await request(isolatedApp)
      .post(path)
      .set("Origin", "http://127.0.0.1:3000")
      .send({});

    assert.equal(
      response.status,
      400,
      `La tentative ${attempt} ne doit pas être bloquée`
    );
  }

  const blocked = await request(isolatedApp)
    .post(path)
      .set("Origin", "http://127.0.0.1:3000")
    .send({});

  assert.equal(blocked.status, 429);
  assert.equal(
    blocked.body.error,
    "Trop de tentatives, réessayez plus tard"
  );

  assert.ok(blocked.headers["retry-after"]);
  assert.ok(blocked.headers["ratelimit"]);
}

test("POST /api/auth/login limite les tentatives répétées", async () => {
  await verifyRateLimit("/api/auth/login");
});

test("POST /api/auth/register limite les tentatives répétées", async () => {
  await verifyRateLimit("/api/auth/register");
});

const csrfCases = [
  {
    name: "une origine externe",
    headers: {
      Origin: "https://attacker.example",
      "Sec-Fetch-Site": "cross-site",
    },
  },
  {
    name: "une origine externe malgré un Fetch-Site contradictoire",
    headers: {
      Origin: "https://attacker.example",
      "Sec-Fetch-Site": "same-origin",
    },
  },
  {
    name: "un sous-domaine de même site",
    headers: {
      Origin: "http://127.0.0.1:3000",
      "Sec-Fetch-Site": "same-site",
    },
  },
  {
    name: "une requête sans indication de provenance",
    headers: {},
  },
];

for (const { name, headers } of csrfCases) {
  test(`CSRF : refuse ${name}`, async () => {
    let pending = request(app).post("/api/auth/logout");

    for (const [header, value] of Object.entries(headers)) {
      pending = pending.set(header, value);
    }

    const response = await pending;

    assert.equal(response.status, 403);
    assert.equal(response.body.error, "Origine interdite");
  });
}

test("CSRF : accepte Sec-Fetch-Site same-origin", async () => {
  const response = await request(app)
    .post("/api/auth/logout")
    .set("Sec-Fetch-Site", "same-origin");

  assert.equal(response.status, 204);
});

test("CSRF : refuse une configuration de production sans APP_ORIGIN", async () => {
  const previousEnv = {
    nodeEnv: process.env.NODE_ENV,
    appOrigin: process.env.APP_ORIGIN,
  };

  try {
    process.env.NODE_ENV = "production";
    delete process.env.APP_ORIGIN;

    const response = await request(app)
      .post("/api/auth/logout")
      .set("Sec-Fetch-Site", "same-origin");

    assert.equal(response.status, 500);
    assert.equal(response.body.error, "Erreur du serveur");
  } finally {
    for (const [key, value] of [
      ["NODE_ENV", previousEnv.nodeEnv],
      ["APP_ORIGIN", previousEnv.appOrigin],
    ]) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
});

function startAppWithOrigin(origin) {
  return spawnSync(
    process.execPath,
    ["--input-type=module", "-e", 'import("./src/app.js")'],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_ENV: "production",
        APP_ORIGIN: origin,
      },
    }
  );
}

test("Production : refuse une origine absente au démarrage", () => {
  const result = startAppWithOrigin("");

  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /APP_ORIGIN/);
});

test("Production : refuse une origine HTTP au démarrage", () => {
  const result = startAppWithOrigin("http://helpjs.example.test");

  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /APP_ORIGIN/);
});

test("Production : accepte une origine HTTPS valide", () => {
  const result = startAppWithOrigin("https://helpjs.example.test");

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
});

test("Production : le cookie JWT possède l'attribut Secure", async () => {
  const previous = {
    nodeEnv: process.env.NODE_ENV,
    appOrigin: process.env.APP_ORIGIN,
  };

  try {
    process.env.NODE_ENV = "production";
    process.env.APP_ORIGIN = "https://helpjs.example.test";

    await withUser(async (user) => {
      const response = await request(app)
        .post("/api/auth/login")
        .set("Origin", process.env.APP_ORIGIN)
        .send({ email: user.email, password });

      assert.equal(response.status, 200);

      const cookie = response.headers["set-cookie"]?.[0];

      assert.ok(cookie);
      assert.match(cookie, /;\s*Secure(?:;|$)/i);
      assert.match(cookie, /HttpOnly/i);
      assert.match(cookie, /SameSite=Lax/i);
    });
  } finally {
    for (const [name, value] of [
      ["NODE_ENV", previous.nodeEnv],
      ["APP_ORIGIN", previous.appOrigin],
    ]) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
});
