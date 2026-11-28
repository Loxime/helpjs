import { HttpError } from "../HttpError.js";

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

export function validateCsrfConfiguration() {
  if (process.env.NODE_ENV !== "production") return;

  const origin = process.env.APP_ORIGIN;
  let parsed;

  try {
    parsed = new URL(origin);
  } catch {
    throw new Error("APP_ORIGIN doit être une origine HTTPS valide");
  }

  if (parsed.protocol !== "https:" || parsed.origin !== origin) {
    throw new Error("APP_ORIGIN doit être une origine HTTPS valide");
  }
}

function allowedOrigins() {
  if (process.env.NODE_ENV === "production") {
    validateCsrfConfiguration();
    return [process.env.APP_ORIGIN];
  }

  if (process.env.APP_ORIGIN) {
    return [process.env.APP_ORIGIN];
  }

  const port = process.env.PORT || "3000";

  return [
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
  ];
}

export function isAllowedOrigin(origin) {
  return typeof origin === "string"
    && allowedOrigins().includes(origin);
}

export function requireSameOrigin(req, res, next) {
  if (safeMethods.has(req.method)) {
    return next();
  }

  try {
    const origins = allowedOrigins();
    const origin = req.get("Origin");
    const fetchSite = req.get("Sec-Fetch-Site");

    if (fetchSite && fetchSite !== "same-origin") {
      throw new HttpError(403, "Origine interdite");
    }

    if (origin && !origins.includes(origin)) {
      throw new HttpError(403, "Origine interdite");
    }

    if (!origin && fetchSite !== "same-origin") {
      throw new HttpError(403, "Origine interdite");
    }

    next();
  } catch (error) {
    next(error);
  }
}
