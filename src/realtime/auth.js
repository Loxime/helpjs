import { isAllowedOrigin } from "../middlewares/csrf.js";
import { verifyToken } from "../services/auth.service.js";
import { findActiveUserById } from "../services/users.service.js";

function connectionDenied() {
  return new Error("Connexion refusée");
}

export async function authenticateSocket(socket) {
  const origin = socket.handshake.headers?.origin;

  if (!isAllowedOrigin(origin)) {
    throw connectionDenied();
  }

  const token = socket.request.cookies?.token;

  if (typeof token !== "string" || !token) {
    throw connectionDenied();
  }

  let payload;

  try {
    payload = verifyToken(token);
  } catch {
    throw connectionDenied();
  }

  if (
    !Number.isSafeInteger(payload?.id)
    || payload.id <= 0
  ) {
    throw connectionDenied();
  }

  const user = await findActiveUserById(payload.id);

  if (!user) {
    throw connectionDenied();
  }

  const authenticatedUser = {
    id: user.id,
    email: user.email,
    role: user.role,
  };

  socket.data.user = authenticatedUser;

  return authenticatedUser;
}
