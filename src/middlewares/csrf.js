import { HttpError } from "../HttpError.js";

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

function allowedOrigins() {
  if (process.env.APP_ORIGIN) {
    return [process.env.APP_ORIGIN];
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("APP_ORIGIN doit être configurée en production");
  }

  const port = process.env.PORT || "3000";

  return [
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
  ];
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
