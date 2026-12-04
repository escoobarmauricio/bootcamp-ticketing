CREATE TABLE request_limits (
  clave text PRIMARY KEY,
  intentos integer NOT NULL CHECK (intentos > 0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX request_limits_expiry_idx ON request_limits (expires_at);

CREATE TABLE captcha_tokens (
  token_hash text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE INDEX captcha_tokens_expiry_idx ON captcha_tokens (expires_at);

CREATE INDEX bookings_pending_user_idx ON bookings (id_usuario) WHERE estado = 'PENDING';
