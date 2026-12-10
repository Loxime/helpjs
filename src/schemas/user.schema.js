import { z } from "zod";
import { roleSchema } from "./common.schema.js";

export const roleUpdateSchema = z.strictObject({ role: roleSchema });
