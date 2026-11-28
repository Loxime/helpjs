import "dotenv/config";
import { createServer } from "node:http";
import { app } from "./app.js";
import { createRealtimeServer } from "./realtime/socket.js";

const port = Number(process.env.PORT ?? 3000);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT doit être compris entre 1 et 65535");
}

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET doit contenir au moins 32 caractères");
}

const httpServer = createServer(app);
app.set("realtime", createRealtimeServer(httpServer));

httpServer.listen(port, "0.0.0.0", () => {
  console.log(`Serveur démarré : http://localhost:${port}`);
});
