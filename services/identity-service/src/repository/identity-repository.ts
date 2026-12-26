import type pg from "pg";
import type { Role, UserRecord, UserStatus } from "../domain/types.js";

export interface RefreshSessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedBySessionId: string | null;
}

function mapUserRow(row: Record<string, unknown>): UserRecord {
  return {
    id: row.id as string,
    email: row.email as string,
    passwordHash: row.password_hash as string,
    fullName: row.full_name as string,
    role: row.role as Role,
    status: row.status as UserStatus,
    createdAt: row.created_at as Date,
    updatedAt: row.updated_at as Date,
  };
}

function mapSessionRow(row: Record<string, unknown>): RefreshSessionRecord {
  return {
    id: row.id as string,
    userId: row.user_id as string,
    tokenHash: row.token_hash as string,
    expiresAt: row.expires_at as Date,
    revokedAt: (row.revoked_at as Date | null) ?? null,
    replacedBySessionId: (row.replaced_by_session_id as string | null) ?? null,
  };
}

export class IdentityRepository {
  constructor(private readonly pool: pg.Pool) {}

  async createUser(params: {
    id: string;
    email: string;
    passwordHash: string;
    fullName: string;
    role: Role;
  }): Promise<UserRecord> {
    const res = await this.pool.query(
      `INSERT INTO users (id, email, password_hash, full_name, role, status)
       VALUES ($1, $2, $3, $4, $5, 'ACTIVE')
       RETURNING *`,
      [params.id, params.email, params.passwordHash, params.fullName, params.role],
    );
    return mapUserRow(res.rows[0]);
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const res = await this.pool.query("SELECT * FROM users WHERE email = $1", [email]);
    return res.rowCount ? mapUserRow(res.rows[0]) : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const res = await this.pool.query("SELECT * FROM users WHERE id = $1", [id]);
    return res.rowCount ? mapUserRow(res.rows[0]) : null;
  }

  async createRefreshSession(params: {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO refresh_sessions (id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [params.id, params.userId, params.tokenHash, params.expiresAt],
    );
  }

  async rotateRefreshSession(params: {
    currentTokenHash: string;
    newSessionId: string;
    newTokenHash: string;
    newExpiresAt: Date;
  }): Promise<{ status: "ok"; user: UserRecord } | { status: "not_found" } | { status: "reused" } | { status: "expired" }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const sessRes = await client.query(
        "SELECT * FROM refresh_sessions WHERE token_hash = $1 FOR UPDATE",
        [params.currentTokenHash],
      );
      if (!sessRes.rowCount) {
        await client.query("ROLLBACK");
        return { status: "not_found" };
      }

      const session = mapSessionRow(sessRes.rows[0]);
      if (session.revokedAt) {
        // Reuse of a rotated/revoked token compromises the chain: revoke all active sessions for the user.
        await client.query(
          "UPDATE refresh_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL",
          [session.userId],
        );
        await client.query("COMMIT");
        return { status: "reused" };
      }

      if (session.expiresAt.getTime() <= Date.now()) {
        await client.query("UPDATE refresh_sessions SET revoked_at = NOW() WHERE id = $1", [session.id]);
        await client.query("COMMIT");
        return { status: "expired" };
      }

      await client.query(
        `INSERT INTO refresh_sessions (id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [params.newSessionId, session.userId, params.newTokenHash, params.newExpiresAt],
      );
      await client.query(
        "UPDATE refresh_sessions SET revoked_at = NOW(), replaced_by_session_id = $2 WHERE id = $1",
        [session.id, params.newSessionId],
      );

      const userRes = await client.query("SELECT * FROM users WHERE id = $1", [session.userId]);
      await client.query("COMMIT");
      if (!userRes.rowCount) return { status: "not_found" };
      return { status: "ok", user: mapUserRow(userRes.rows[0]) };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async revokeRefreshSessionByHash(tokenHash: string): Promise<void> {
    await this.pool.query(
      "UPDATE refresh_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL",
      [tokenHash],
    );
  }
}
