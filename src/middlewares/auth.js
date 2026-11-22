import { HttpError } from "../HttpError.js";
import { verifyToken } from "../services/auth.service.js";
import { findActiveUserById } from "../services/users.service.js";

export async function loadUser(req, res, next) {
  req.user = null;
  res.locals.user = null;

  const token = req.cookies?.token;

  if (!token) return next();

  let payload;

  try {
    payload = verifyToken(token);
  } catch {
    res.clearCookie("token");
    return next();
  }

  if (!Number.isSafeInteger(payload.id) || payload.id <= 0) {
    res.clearCookie("token");
    return next();
  }

  try {
    const user = await findActiveUserById(payload.id);

    if (!user) {
      res.clearCookie("token");
      return next();
    }

    req.user = user;
    res.locals.user = user;

    next();
  } catch (error) {
    next(error);
  }
}

export function requireAuth(req, res, next) {
  if (req.user) return next();

  if (req.originalUrl.startsWith("/api")) {
    throw new HttpError(401, "Connexion requise");
  }

  res.redirect("/login");
}
