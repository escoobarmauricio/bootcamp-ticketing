import { Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import { AuthController } from "./auth.controller";
import { loginSchema, registerSchema } from "./auth.validation";
import { Protection } from "../../security/protection";

/** Montado en /api/auth */
export function createAuthRouter(auth: AuthController, protection: Protection) {
  const router = Router();

  router.post("/register", ...protection.register, validate({ body: registerSchema }), protection.captcha("register"), auth.register);
  router.post("/login", ...protection.login, validate({ body: loginSchema }), auth.login);

  return router;
}
