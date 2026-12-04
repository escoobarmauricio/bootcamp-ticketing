import { createHash } from "node:crypto";
import { TurnstileConfig } from "../config/security";
import { AppError } from "../errors/AppError";
import { SecurityRepository } from "./security.repository";

export type CaptchaAction = "register" | "booking";

export class TurnstileService {
  constructor(
    private readonly config: TurnstileConfig,
    private readonly repository: SecurityRepository,
    private readonly request: typeof fetch = fetch,
  ) {}

  async verify(token: string | undefined, action: CaptchaAction, ip: string): Promise<void> {
    if (!token?.trim() || token.length > 2048) throw AppError.badRequest("Completá la verificación de seguridad");
    token = token.trim();
    // La base evita reutilizaciones simultáneas entre procesos.
    if (this.config.mode === "live" && !(await this.repository.claimToken(createHash("sha256").update(token).digest("hex")))) {
      throw AppError.badRequest("La verificación ya se usó. Completala nuevamente");
    }
    let result: { success?: boolean; hostname?: string; action?: string; metadata?: { result_with_testing_key?: boolean } };
    try {
      const response = await this.request("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret: this.config.secretKey, response: token, remoteip: ip }),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error("Siteverify no disponible");
      result = await response.json();
      if (!result || typeof result !== "object") throw new Error("Respuesta inválida");
    } catch {
      throw new AppError(503, "No se pudo verificar tu solicitud. Probá nuevamente en unos momentos");
    }
    if (result.success !== true) throw AppError.badRequest("La verificación venció o no es válida. Completala nuevamente");
    if (this.config.mode === "live" && (
      !this.config.hostnames.includes(result.hostname?.toLowerCase() ?? "") || result.action !== action ||
      result.metadata?.result_with_testing_key
    )) throw AppError.badRequest("La verificación no corresponde a esta solicitud");
  }
}
