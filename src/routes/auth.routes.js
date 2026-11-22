import { Router } from "express";
import { z } from "zod";

import { HttpError } from "../HttpError.js";
import {
  register,
  login,
  signToken,
} from "../services/auth.service.js";

export const router = Router();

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

router.post("/register", async (req, res) => {
  const data = parseBody(registerSchema, req.body);
  const user = await register(data);

  res.status(201).json(user);
});

router.post("/login", async (req, res) => {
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
