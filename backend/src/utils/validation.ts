import { z } from "zod";

/**
 * Id de PostgreSQL (UUID, 8-4-4-4-12 caracteres hexadecimales).
 * Se acepta cualquier UUID con ese formato (también los generados al migrar desde MongoDB).
 */
export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const entityId = z.string().trim().regex(UUID_REGEX, "Id inválido");

export const idParamSchema = z.object({ id: entityId });

export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID_REGEX.test(value);

/** Escapa los comodines de LIKE/ILIKE (% _ \) para buscar el texto del usuario literalmente. */
export const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** true si el número tiene como máximo 2 decimales (importes en pesos con centavos). */
export const hasAtMostTwoDecimals = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;

/** Convierte un NUMERIC de PostgreSQL (llega como texto para no perder precisión) a number para el JSON. */
export const toAmount = (value: string | number) => Number(value);
