import express from "express";
import cookieParser from "cookie-parser";

import { router as apiRouter } from "./routes/api.routes.js";
import { router as authRouter } from "./routes/auth.routes.js";
import { loadUser } from "./middlewares/auth.js";
import { requireSameOrigin, validateCsrfConfiguration } from "./middlewares/csrf.js";
import { notFound, errorHandler } from "./middlewares/errors.js";

validateCsrfConfiguration();

export const app = express();

app.use(express.json());
app.use(cookieParser());

app.use(requireSameOrigin);

app.use(loadUser);

app.use("/api/auth", authRouter);
app.use("/api/tickets", apiRouter);

app.use(notFound);
app.use(errorHandler);