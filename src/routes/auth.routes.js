import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";

import { HttpError } from "../HttpError.js";
import {
  register,
  login,
  signToken,
} from "../services/auth.service.js";



const emailSchema = z.string()
  .trim()
  .toLowerCase()
  .pipe(z.email().max(254));

const validPasswordSize = (value) =>
  Buffer.byteLength(value, "utf8") <= 72;

const registerSchema = z.object({
  email: emailSchema,
  password: z.string()
    .min(12)
    .refine(validPasswordSize),
});

const loginSchema = z.object({
  email: emailSchema,
  password: z.string()
    .min(1)
    .refine(validPasswordSize),
});

function parseBody(schema, body) {
  const result = schema.safeParse(body);

  if (!result.success) {
    throw new HttpError(400, "Données invalides");
  }

  return result.data;
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
  };
}

export function createAuthRouter() {
  const router = Router();

  const limiterOptions = {
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
      error: "Trop de tentatives, réessayez plus tard",
    },
  };

  const registerLimiter = rateLimit({
    ...limiterOptions,
    windowMs: 60 * 60 * 1000,
    limit: 10,
  });

  const loginLimiter = rateLimit({
    ...limiterOptions,
    windowMs: 15 * 60 * 1000,
    limit: 10,
  });  router.post("/register", registerLimiter, async (req, res) => {
    const data = parseBody(registerSchema, req.body);
    const user = await register(data);

    res.status(201).json(user);
  });

  router.post("/login", loginLimiter, async (req, res) => {
    const data = parseBody(loginSchema, req.body);
    const user = await login(data);

    res.cookie("token", signToken(user), {
      ...cookieOptions(),
      maxAge: 2 * 60 * 60 * 1000,
    });

    res.json(user);
  });

  router.post("/logout", (req, res) => {
    res.clearCookie("token", cookieOptions());
    res.status(204).end();
  });

  return router;
}

export const router = createAuthRouter();
