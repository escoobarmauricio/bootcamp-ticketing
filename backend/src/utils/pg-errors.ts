/** Códigos de error de PostgreSQL que la API traduce a respuestas claras. */
export const PG_ERRORS = {
  uniqueViolation: "23505",
  foreignKeyViolation: "23503",
  checkViolation: "23514",
  invalidTextRepresentation: "22P02",
} as const;

export const pgErrorCode = (err: unknown): string | undefined =>
  typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : undefined;

export const isUniqueViolation = (err: unknown) => pgErrorCode(err) === PG_ERRORS.uniqueViolation;
