-- 001: esquema inicial de Ticket API (PostgreSQL 13 o superior; gen_random_uuid() viene incluido).
-- Lo aplica `npm run db:migrate` dentro de una transacción: si algo falla, no queda nada a medias.

-- ---------------------------------------------------------------------------
-- Usuarios
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre      text        NOT NULL CHECK (length(trim(nombre)) > 0),
  email       text        NOT NULL,
  password    text        NOT NULL,                       -- hash bcrypt, nunca en claro
  rol         text        NOT NULL DEFAULT 'user' CHECK (rol IN ('user', 'admin', 'organizer')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_minusculas CHECK (email = lower(email)),
  CONSTRAINT users_email_unico UNIQUE (email)              -- también resuelve dos registros simultáneos
);

-- ---------------------------------------------------------------------------
-- Eventos
-- ---------------------------------------------------------------------------
CREATE TABLE events (
  id                uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo            text          NOT NULL CHECK (length(trim(titulo)) > 0),
  descripcion       text          NOT NULL DEFAULT '',
  fecha             timestamptz   NOT NULL,
  nombre_lugar      text          NOT NULL,
  ciudad            text          NOT NULL,
  longitud          double precision NOT NULL CHECK (longitud BETWEEN -180 AND 180),
  latitud           double precision NOT NULL CHECK (latitud BETWEEN -90 AND 90),
  es_local          boolean       NOT NULL DEFAULT true,
  -- NUMERIC guarda los importes exactos (sin errores de redondeo de punto flotante).
  precio            numeric(12,2) NOT NULL CHECK (precio >= 0),
  -- Última red de seguridad contra la sobreventa: el stock nunca puede quedar negativo.
  stock_disponible  integer       NOT NULL CHECK (stock_disponible >= 0),
  created_at        timestamptz   NOT NULL DEFAULT now()
);

CREATE INDEX events_fecha_idx ON events (fecha);

-- ---------------------------------------------------------------------------
-- Reservas
-- ---------------------------------------------------------------------------
CREATE TABLE bookings (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  id_usuario       uuid          NOT NULL REFERENCES users (id)  ON DELETE RESTRICT,
  id_evento        uuid          NOT NULL REFERENCES events (id) ON DELETE RESTRICT,
  cantidad         integer       NOT NULL CHECK (cantidad > 0),
  -- Precio del evento en el momento de reservar: si luego cambia, la reserva respeta este valor.
  precio_unitario  numeric(12,2) NOT NULL CHECK (precio_unitario >= 0),
  estado           text          NOT NULL DEFAULT 'PENDING' CHECK (estado IN ('PENDING', 'COMPLETED', 'EXPIRED')),
  expires_at       timestamptz   NOT NULL,
  created_at       timestamptz   NOT NULL DEFAULT now()
);

-- "Mis reservas" ordenadas de la más nueva a la más vieja.
CREATE INDEX bookings_usuario_idx ON bookings (id_usuario, created_at DESC);
-- Consultas y claves foráneas por evento.
CREATE INDEX bookings_evento_idx ON bookings (id_evento);
-- Índice parcial: el job de expiración solo mira reservas PENDING.
CREATE INDEX bookings_pendientes_vencimiento_idx ON bookings (expires_at) WHERE estado = 'PENDING';

-- ---------------------------------------------------------------------------
-- Tickets
-- ---------------------------------------------------------------------------
CREATE TABLE tickets (
  id            uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  -- UNIQUE: una reserva emite como máximo un ticket (y un único QR), aunque el pago se reintente.
  id_reserva    uuid          NOT NULL UNIQUE REFERENCES bookings (id) ON DELETE RESTRICT,
  codigo_qr     text          NOT NULL UNIQUE,
  estado        text          NOT NULL DEFAULT 'ACTIVO' CHECK (estado IN ('ACTIVO', 'USADO', 'CANCELADO')),
  monto_pagado  numeric(14,2) NOT NULL CHECK (monto_pagado >= 0),
  fecha_compra  timestamptz   NOT NULL DEFAULT now()
);
