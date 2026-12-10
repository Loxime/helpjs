import { HttpError } from "../HttpError.js";

export function validate(schema, source = "body", message = "Données invalides") {
  return (req, res, next) => {
    const result = schema.safeParse(req[source]);

    if (!result.success) {
      throw new HttpError(400, message);
    }

    // Express 5 expose req.query via un getter : conserver les valeurs validées à part.
    req.validated ??= {};
    req.validated[source] = result.data;
    next();
  };
}
