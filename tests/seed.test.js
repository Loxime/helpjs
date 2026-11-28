import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { validateDemoSeedEnvironment } from "../prisma/seed.js";

test("Seed : confirmation explicite obligatoire", () => {
  assert.throws(
    () => validateDemoSeedEnvironment({
      NODE_ENV: "development",
      DATABASE_URL: "file:/app/prisma/helpjs.demo.db",
    }),
    /confirmation/i
  );
});

test("Seed : exécution interdite en production", () => {
  assert.throws(
    () => validateDemoSeedEnvironment({
      NODE_ENV: "production",
      DATABASE_URL: "file:/app/prisma/helpjs.demo.db",
      DEMO_SEED_CONFIRM: "YES",
    }),
    /production/i
  );
});

test("Seed : bases applicative et de test protégées", () => {
  for (const database of ["helpjs.db", "helpjs.test.db"]) {
    assert.throws(
      () => validateDemoSeedEnvironment({
        NODE_ENV: "development",
        DATABASE_URL: `file:/app/prisma/${database}`,
        DEMO_SEED_CONFIRM: "YES",
      }),
      /démonstration/i
    );
  }
});

test("Seed : données complètes, hachées et sans doublons", () => {
  const directory = mkdtempSync(join(tmpdir(), "helpjs-seed-"));

  const env = {
    ...process.env,
    NODE_ENV: "development",
    DEMO_SEED_CONFIRM: "YES",
    DATABASE_URL: `file:${directory}/helpjs.demo.db`,
  };

  const run = (command, args, customEnv = env) =>
    execFileSync(command, args, {
      cwd: process.cwd(),
      env: customEnv,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  const inspect = `
    import { prisma } from "./src/db.js";

    try {
      const users = await prisma.user.findMany({
        select: { role: true, passwordHash: true },
      });

      const result = {
        users: users.length,
        roles: users.map(user => user.role).sort(),
        passwordsHashed: users.every(user =>
          user.passwordHash.startsWith("$2")
        ),
        tickets: await prisma.ticket.count(),
        comments: await prisma.comment.count(),
      };

      console.log(JSON.stringify(result));
    } finally {
      await prisma.$disconnect();
    }
  `;

  try {
    run("./node_modules/.bin/prisma", ["migrate", "deploy"]);

    run(process.execPath, ["prisma/seed.js"]);

    const first = JSON.parse(run(process.execPath, [
      "--input-type=module",
      "-e",
      inspect,
    ]));

    assert.deepEqual(first, {
      users: 3,
      roles: ["ADMIN", "TECH", "USER"],
      passwordsHashed: true,
      tickets: 4,
      comments: 6,
    });

    run(process.execPath, ["prisma/seed.js"]);

    const second = JSON.parse(run(process.execPath, [
      "--input-type=module",
      "-e",
      inspect,
    ]));

    assert.deepEqual(second, first);

    assert.throws(() => {
      run(process.execPath, ["prisma/seed.js"], {
        ...env,
        NODE_ENV: "production",
      });
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
