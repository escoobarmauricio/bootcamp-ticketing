import { Queryable } from "../../config/database";
import { AppError } from "../../errors/AppError";
import { isUniqueViolation } from "../../utils/pg-errors";
import { NewUser, Rol, User } from "./user.types";

export interface UserRepository {
  findById(id: string): Promise<User | undefined>;
  findByEmail(email: string): Promise<User | undefined>;
  findAll(): Promise<User[]>;
  create(data: NewUser): Promise<User>;
  updateRol(id: string, rol: Rol): Promise<User | undefined>;
}

interface UserRow {
  id: string;
  nombre: string;
  email: string;
  password: string;
  rol: Rol;
  created_at: Date;
}

const COLUMNS = "id, nombre, email, password, rol, created_at";

const toDomain = (row: UserRow): User => ({
  id: row.id,
  nombre: row.nombre,
  email: row.email,
  password: row.password,
  rol: row.rol,
  createdAt: row.created_at,
});

export class PgUserRepository implements UserRepository {
  constructor(private readonly db: Queryable) {}

  async findById(id: string) {
    const { rows } = await this.db.query<UserRow>(`SELECT ${COLUMNS} FROM users WHERE id = $1`, [id]);
    return rows[0] ? toDomain(rows[0]) : undefined;
  }

  async findByEmail(email: string) {
    const { rows } = await this.db.query<UserRow>(`SELECT ${COLUMNS} FROM users WHERE email = $1`, [
      email.trim().toLowerCase(),
    ]);
    return rows[0] ? toDomain(rows[0]) : undefined;
  }

  async findAll() {
    const { rows } = await this.db.query<UserRow>(`SELECT ${COLUMNS} FROM users ORDER BY created_at, id`);
    return rows.map(toDomain);
  }

  async create(data: NewUser) {
    try {
      const { rows } = await this.db.query<UserRow>(
        `INSERT INTO users (nombre, email, password, rol) VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
        [data.nombre, data.email.trim().toLowerCase(), data.password, data.rol],
      );
      return toDomain(rows[0]);
    } catch (err) {
      // Dos registros simultáneos con el mismo email: lo resuelve la restricción UNIQUE.
      if (isUniqueViolation(err)) throw AppError.conflict("El email ya está registrado");
      throw err;
    }
  }

  async updateRol(id: string, rol: Rol) {
    const { rows } = await this.db.query<UserRow>(`UPDATE users SET rol = $2 WHERE id = $1 RETURNING ${COLUMNS}`, [
      id,
      rol,
    ]);
    return rows[0] ? toDomain(rows[0]) : undefined;
  }
}
