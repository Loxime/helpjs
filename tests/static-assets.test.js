import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";

import { app } from "../src/app.js";

test("GET /assets/css/common.css sert une feuille de style", async () => {
  const response = await request(app).get("/assets/css/common.css");

  assert.equal(response.status, 200);
  assert.match(response.headers["content-type"], /text\/css/);
  assert.match(response.text, /--helpjs-text:/);
});

test("Une ressource statique inexistante retourne HTTP 404", async () => {
  const response = await request(app).get("/assets/css/introuvable.css");

  assert.equal(response.status, 404);
});
