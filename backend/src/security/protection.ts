import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { RequestHandler } from "express";
import { Pool } from "pg";
import { env } from "../config/env";
import { TurnstileConfig } from "../config/security";
import { AppError } from "../errors/AppError";
import { SecurityRepository } from "./security.repository";
import { CaptchaAction, TurnstileService } from "./turnstile.service";

export const RATE_POLICIES = {
  registerIp: { limit: 10, seconds: 3600 },
  loginIp: { limit: 60, seconds: 900 },
  loginAccount: { limit: 10, seconds: 900 },
  bookingIp: { limit: 60, seconds: 60 },
  bookingUser: { limit: 20, seconds: 60 },
  webhookIp: { limit: 300, seconds: 60 },
};
export interface SecurityOptions {
  turnstile?: TurnstileConfig;
  request?: typeof fetch;
  policies?: typeof RATE_POLICIES;
}

export function createProtection(pool: Pool, options: SecurityOptions = {}) {
  const repository = new SecurityRepository(pool);
  const verifier = new TurnstileService(options.turnstile ?? env.security.turnstile, repository, options.request);
  const policies = options.policies ?? RATE_POLICIES;
  const identity: RequestHandler = (req, res, next) => {
    const supplied = Buffer.from(req.get("X-Api-Proxy-Secret") ?? "");
    const expected = Buffer.from(env.security.proxySecret);
    const trusted = supplied.length === expected.length && timingSafeEqual(supplied, expected);
    const forwarded = req.get("X-Ticketing-Client-IP");
    const direct = req.socket.remoteAddress ?? "127.0.0.1";
    const ip = trusted && forwarded ? forwarded : direct;
    const normalized = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
    if (!isIP(normalized)) return next(AppError.badRequest("Dirección de cliente inválida"));
    res.locals.clientIp = normalized;
    next();
  };
  const limit = (policy: keyof typeof RATE_POLICIES, by: "ip" | "account" | "user"): RequestHandler => async (req, res, next) => {
    try {
      const value = by === "user" ? req.auth!.userId : by === "account" ? String(req.body?.email ?? "").trim().toLowerCase() : res.locals.clientIp;
      const hash = createHmac("sha256", env.security.proxySecret).update(value).digest("hex");
      const { allowed, retryAfter } = await repository.consume(`${policy}:${hash}`, policies[policy].limit, policies[policy].seconds);
      if (!allowed) {
        res.set("Retry-After", String(retryAfter));
        const minutes = Math.ceil(retryAfter / 60);
        throw new AppError(429, `Demasiados intentos. Reintentá en ${minutes} ${minutes === 1 ? "minuto" : "minutos"}`);
      }
      next();
    } catch (error) { next(error); }
  };
  const captcha = (action: CaptchaAction): RequestHandler => async (req, res, next) => {
    try { await verifier.verify(req.get("X-Turnstile-Token"), action, res.locals.clientIp); next(); }
    catch (error) { next(error); }
  };
  return {
    identity,
    register: [limit("registerIp", "ip")],
    login: [limit("loginIp", "ip"), limit("loginAccount", "account")],
    booking: [limit("bookingIp", "ip"), limit("bookingUser", "user")],
    checkout: [limit("bookingIp", "ip"), limit("bookingUser", "user")],
    webhook: limit("webhookIp", "ip"),
    captcha,
  };
}

export type Protection = ReturnType<typeof createProtection>;
