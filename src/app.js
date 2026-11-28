import { fileURLToPath } from "node:url";
import express from "express";
import cookieParser from "cookie-parser";

import { router as apiRouter } from "./routes/api.routes.js";
import { router as adminRouter } from "./routes/admin.routes.js";
import { router as authRouter } from "./routes/auth.routes.js";
import { router as webRouter } from "./routes/web.routes.js";
import { loadUser } from "./middlewares/auth.js";
import { requireSameOrigin, validateCsrfConfiguration } from "./middlewares/csrf.js";
import { notFound, errorHandler } from "./middlewares/errors.js";

validateCsrfConfiguration();

export const app = express();

app.set("view engine", "ejs");
app.set("views", fileURLToPath(new URL("./views/", import.meta.url)));

app.use(express.json());
app.use(cookieParser());

app.use(
  "/assets",
  express.static(
    fileURLToPath(new URL("./public/", import.meta.url)),
    {
      index: false,
      dotfiles: "deny",
      redirect: false,
    },
  ),
);

app.use(requireSameOrigin);

app.use(loadUser);

app.use(webRouter);

app.use("/api/auth", authRouter);
app.use("/api/tickets", apiRouter);
app.use("/api/admin", adminRouter);

app.use(notFound);
app.use(errorHandler);