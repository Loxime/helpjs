import assert from "node:assert/strict";
import { test } from "node:test";
import { errorHandler } from "../src/middlewares/errors.js";

for (const status of [500, 502, 503]) {
  test(`HTTP ${status} : les détails internes sont masqués`, () => {
    const response = {
      status(code) { this.code = code; return this; },
      json(body) { this.body = body; return this; },
    };
    errorHandler({ status, message: "Détail confidentiel" }, {}, response, () => assert.fail());
    assert.equal(response.code, status);
    assert.deepEqual(response.body, { error: "Erreur du serveur" });
  });
}
