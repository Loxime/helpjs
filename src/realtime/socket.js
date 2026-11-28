import cookieParser from "cookie-parser";
import { Server } from "socket.io";
import { z } from "zod";

import { isAllowedOrigin } from "../middlewares/csrf.js";
import { getVisibleTicketById } from "../services/tickets.service.js";
import { findActiveUserById } from "../services/users.service.js";
import { authenticateSocket } from "./auth.js";

const joinTicketSchema = z.strictObject({
  ticketId: z.number().int().positive().max(2147483647),
});

async function handleTicketJoin(socket, payload, acknowledge) {
  if (typeof acknowledge !== "function") {
    return;
  }

  const parsed = joinTicketSchema.safeParse(payload);

  if (!parsed.success) {
    acknowledge({
      ok: false,
      error: "Données invalides",
    });

    return;
  }

  try {
    const user = await findActiveUserById(socket.data.user.id);

    if (!user || user.role !== socket.data.user.role) {
      socket.disconnect(true);
      return;
    }

    const ticket = await getVisibleTicketById(
      user,
      parsed.data.ticketId
    );

    if (!ticket) {
      acknowledge({
        ok: false,
        error: "Ticket introuvable",
      });

      return;
    }

    await socket.join(`ticket:${ticket.id}`);

    acknowledge({ ok: true });
  } catch {
    acknowledge({
      ok: false,
      error: "Erreur du serveur",
    });
  }
}

export function createRealtimeServer(httpServer) {
  const io = new Server(httpServer, {
    allowRequest(request, callback) {
      callback(
        null,
        isAllowedOrigin(request.headers.origin)
      );
    },
  });

  io.engine.use(cookieParser());

  io.use(async (socket, next) => {
    try {
      await authenticateSocket(socket);
      next();
    } catch {
      next(new Error("Connexion refusée"));
    }
  });

  io.on("connection", (socket) => {
    const user = socket.data.user;

    socket.join(`user:${user.id}`);

    if (user.role === "TECH" || user.role === "ADMIN") {
      socket.join("staff");
    }

    socket.on("ticket:join", (payload, acknowledge) => {
      void handleTicketJoin(socket, payload, acknowledge);
    });
  });

  return io;
}

export async function notifyTicketSubscribers(
  io,
  ticketId,
  eventName,
  payload
) {
  if (!io) {
    return;
  }

  const room = `ticket:${ticketId}`;
  const sockets = await io.in(room).fetchSockets();

  await Promise.all(sockets.map(async (socket) => {
    const identity = socket.data.user;

    const user = identity
      ? await findActiveUserById(identity.id)
      : null;

    if (!user || user.role !== identity.role) {
      socket.disconnect(true);
      return;
    }

    const ticket = await getVisibleTicketById(user, ticketId);

    if (!ticket) {
      await socket.leave(room);
      return;
    }

    socket.emit(eventName, payload);
  }));
}
