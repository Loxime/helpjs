import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { validate } from "../middlewares/validate.js";
import { loginSchema, registerSchema } from "../schemas/auth.schema.js";
import {
  register,
  login,
  signToken,
} from "../services/auth.service.js";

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
  });

  router.post("/register", registerLimiter, validate(registerSchema), async (req, res) => {
    const user = await register(req.validated.body);

    res.status(201).json(user);
  });

  router.post("/login", loginLimiter, validate(loginSchema), async (req, res) => {
    const user = await login(req.validated.body);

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
