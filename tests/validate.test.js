import assert from "node:assert/strict";
import { test } from "node:test";
import { validate } from "../src/middlewares/validate.js";

test("Validation : conserve les données normalisées sans modifier la requête", () => {
  const req = { query: { page: "2" } };
  const schema = { safeParse: value => ({ success: true, data: { page: Number(value.page) } }) };
  let calls = 0;
  validate(schema, "query")(req, {}, () => { calls++; });
  assert.deepEqual(req.validated.query, { page: 2 });
  assert.deepEqual(req.query, { page: "2" });
  assert.equal(calls, 1);
});

test("Validation : refuse les données invalides sans appeler next", () => {
  const schema = { safeParse: () => ({ success: false }) };
  assert.throws(
    () => validate(schema, "params", "Identifiant invalide")({}, {}, () => assert.fail()),
    { status: 400, message: "Identifiant invalide" }
  );
});

test("Validation : plusieurs sources peuvent être validées sur la même requête", () => {
  const req = { params: { id: "1" }, body: { title: "ticket" } };
  const schema = { safeParse: value => ({ success: true, data: value }) };
  validate(schema, "params")(req, {}, () => {});
  validate(schema)(req, {}, () => {});
  assert.deepEqual(req.validated, { params: req.params, body: req.body });
});
