# PostgreSQL para desarrollar (Windows)

Cada integrante usa **su propia base PostgreSQL** en su PC. No hace falta internet ni compartir contraseñas.
Se necesita **PostgreSQL 13 o superior** (recomendado: la última versión estable).

## 1. Instalar PostgreSQL

1. Entra a <https://www.postgresql.org/download/windows/> → **Download the installer** (EDB) → la versión más reciente para *Windows x86-64*.
2. Ejecuta el instalador:
   - Componentes: deja **PostgreSQL Server**, **pgAdmin 4** (interfaz gráfica) y **Command Line Tools**. *Stack Builder* no hace falta.
   - **Password:** la clave del usuario administrador `postgres`. Anótala: va en el `.env`.
   - **Port:** `5432` (el que viene).
   - **Locale:** el predeterminado.
3. Al terminar, PostgreSQL queda instalado como **servicio de Windows** y arranca solo.

> Alternativa con Docker (si ya lo usas):
> `docker run --name tickets-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=tickets -p 5432:5432 -d postgres:17`

## 2. Crear la base `tickets`

Con **pgAdmin**: conecta al servidor local → clic derecho en *Databases* → **Create → Database...** → nombre `tickets` → **Save**.

O desde PowerShell (las herramientas quedan en `C:\Program Files\PostgreSQL\<versión>\bin`):

```powershell
& "C:\Program Files\PostgreSQL\17\bin\createdb.exe" -U postgres tickets
```

## 3. Configurar el proyecto

En `backend/`:

```powershell
Copy-Item .env.example .env
```

Completa al menos:

```
DATABASE_URL=postgres://postgres:TU_CLAVE@127.0.0.1:5432/tickets
JWT_SECRET=una-frase-larga-cualquiera-de-40-caracteres-o-mas
```

> Si la clave tiene caracteres especiales (`@ : / ? # %`), codifícalos en la URL (`@` → `%40`) o elige una clave solo con letras y números.

## 4. Crear las tablas, cargar datos y arrancar

```powershell
npm install
npm run db:migrate   # crea las tablas (solo aplica migraciones nuevas; nunca borra datos)
npm run seed         # usuarios y eventos de ejemplo (no borra nada; se puede repetir)
npm run dev          # debe decir "PostgreSQL conectado" y "Ticket API escuchando..."
```

Para mirar los datos: en **pgAdmin** → `tickets` → *Schemas* → *public* → *Tables* (`users`, `events`, `bookings`, `tickets`, `schema_migrations`) → clic derecho → **View/Edit Data**.

## Migraciones

- Están en `backend/migrations/` como archivos `.sql` numerados (`001_...sql`, `002_...sql`).
- `npm run db:migrate` aplica en orden las que faltan, cada una en una transacción, y las anota en la tabla `schema_migrations`.
- Para cambiar el esquema **no se edita** una migración ya aplicada: se agrega un archivo nuevo (`002_agrega_tal_cosa.sql`).

## Base en la nube (opcional)

Para una base compartida o para publicar la API sirve cualquier PostgreSQL administrado (Neon, Supabase, Render, Railway…). Se crea la base, se copia su cadena de conexión en `DATABASE_URL` (normalmente termina en `?sslmode=require`) y se ejecuta `npm run db:migrate`.

## Problemas frecuentes

| Síntoma | Causa y solución |
|---|---|
| `connect ECONNREFUSED 127.0.0.1:5432` | PostgreSQL no está corriendo. `Get-Service postgresql*`; si está detenido: `Start-Service postgresql-x64-17` (PowerShell como administrador; el nombre cambia según la versión). |
| `password authentication failed for user "postgres"` | Clave incorrecta en `DATABASE_URL`. |
| `database "tickets" does not exist` | Falta crear la base (paso 2). |
| `La base no tiene las tablas. Ejecuta primero: npm run db:migrate` | Eso mismo: faltan las migraciones. |
| `Falta la variable de entorno DATABASE_URL` | No existe el `.env` o no está dentro de `backend/`. |
| `function gen_random_uuid() does not exist` | PostgreSQL anterior a la versión 13. Actualiza PostgreSQL. |
