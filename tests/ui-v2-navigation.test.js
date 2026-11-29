import assert from "node:assert/strict";
import test from "node:test";
import ejs from "ejs";

test("UI V2 : la création active le bon lien", async () => {
  for (const role of ["USER", "TECH", "ADMIN"]) {
    const html = await ejs.renderFile(
      "src/views/new-ticket.ejs",
      {
        user: {
          id: 1,
          role,
          email: "test@example.test",
        },
      }
    );

    assert.ok(
      html.includes('href="/tickets/new" aria-current="page"'),
      `Lien de création non actif pour ${role}`
    );

    assert.ok(
      !html.includes('href="/tickets" aria-current="page"'),
      `Lien Tickets actif à tort pour ${role}`
    );
  }
});
