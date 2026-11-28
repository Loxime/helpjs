import cookieParser from "cookie-parser";
import { Server } from "socket.io";

import { isAllowedOrigin } from "../middlewares/csrf.js";
import { authenticateSocket } from "./auth.js";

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

  return io;
}
