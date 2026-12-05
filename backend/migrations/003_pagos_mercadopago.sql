CREATE TABLE payment_checkouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_reserva uuid NOT NULL UNIQUE REFERENCES bookings(id) ON DELETE RESTRICT,
  preference_id text UNIQUE,
  checkout_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE provider_payments (
  id text PRIMARY KEY,
  checkout_id uuid NOT NULL REFERENCES payment_checkouts(id) ON DELETE RESTRICT,
  estado text NOT NULL,
  resultado text NOT NULL CHECK (resultado IN ('PENDING','CONFIRMED','REJECTED','REVIEW_REQUIRED','REFUNDED')),
  motivo text,
  monto numeric(14,2) NOT NULL CHECK (monto >= 0),
  moneda text NOT NULL,
  provider_updated_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX provider_payments_checkout_idx ON provider_payments(checkout_id);
