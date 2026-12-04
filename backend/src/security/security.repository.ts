import { Queryable } from "../config/database";

export class SecurityRepository {
  private nextCleanup = 0;
  constructor(private readonly db: Queryable) {}

  async consume(key: string, limit: number, seconds: number) {
    await this.cleanup();
    const { rows } = await this.db.query<{ intentos: number; retry_after: number }>(
      `INSERT INTO request_limits (clave, intentos, expires_at)
       VALUES ($1, 1, clock_timestamp() + make_interval(secs => $3))
       ON CONFLICT (clave) DO UPDATE SET
         intentos = CASE WHEN request_limits.expires_at <= clock_timestamp() THEN 1
                         ELSE LEAST(request_limits.intentos + 1, $2::int + 1) END,
         expires_at = CASE WHEN request_limits.expires_at <= clock_timestamp()
                           THEN clock_timestamp() + make_interval(secs => $3)
                           ELSE request_limits.expires_at END
       RETURNING intentos, GREATEST(1, CEIL(EXTRACT(EPOCH FROM expires_at - clock_timestamp())))::int AS retry_after`,
      [key, limit, seconds],
    );
    return { allowed: rows[0].intentos <= limit, retryAfter: rows[0].retry_after };
  }

  async claimToken(hash: string): Promise<boolean> {
    await this.cleanup();
    const result = await this.db.query(
      `INSERT INTO captcha_tokens (token_hash, expires_at) VALUES ($1, clock_timestamp() + interval '5 minutes')
       ON CONFLICT DO NOTHING`, [hash],
    );
    return result.rowCount === 1;
  }

  private async cleanup() {
    if (Date.now() < this.nextCleanup) return;
    this.nextCleanup = Date.now() + 60_000;
    await this.db.query("DELETE FROM request_limits WHERE expires_at < clock_timestamp()");
    await this.db.query("DELETE FROM captcha_tokens WHERE expires_at < clock_timestamp()");
  }
}
