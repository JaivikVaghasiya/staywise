import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import type { Config } from "../config.js";
import { AppError, type PublicUser, type Role, toPublicUser } from "../domain/types.js";
import type { IdentityRepository } from "../repository/identity-repository.js";
import { generateRefreshToken, hashRefreshToken, signAccessToken } from "../security/tokens.js";

export interface AuthResult {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export class AuthService {
  constructor(
    private readonly repo: IdentityRepository,
    private readonly cfg: Config,
  ) {}

  async register(input: {
    email: string;
    password: string;
    fullName: string;
    role: Exclude<Role, "ADMIN">;
  }): Promise<AuthResult> {
    const email = input.email.trim().toLowerCase();
    const existing = await this.repo.findUserByEmail(email);
    if (existing) {
      throw new AppError(409, "EMAIL_ALREADY_EXISTS", "An account with this email already exists.");
    }

    const passwordHash = await bcrypt.hash(input.password, this.cfg.BCRYPT_COST);
    const user = await this.repo.createUser({
      id: randomUUID(),
      email,
      passwordHash,
      fullName: input.fullName.trim(),
      role: input.role,
    });

    return this.issueTokens(user);
  }

  async login(input: { email: string; password: string }): Promise<AuthResult> {
    const email = input.email.trim().toLowerCase();
    const user = await this.repo.findUserByEmail(email);
    if (!user) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
    }
    if (user.status !== "ACTIVE") {
      throw new AppError(403, "ACCOUNT_SUSPENDED", "This account is suspended.");
    }

    const matches = await bcrypt.compare(input.password, user.passwordHash);
    if (!matches) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
    }

    return this.issueTokens(user);
  }

  async refresh(refreshToken: string): Promise<AuthResult> {
    const currentHash = hashRefreshToken(refreshToken);
    const newRefreshToken = generateRefreshToken();
    const newExpiresAt = new Date(Date.now() + this.cfg.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

    const rotated = await this.repo.rotateRefreshSession({
      currentTokenHash: currentHash,
      newSessionId: randomUUID(),
      newTokenHash: hashRefreshToken(newRefreshToken),
      newExpiresAt,
    });

    if (rotated.status === "reused") {
      throw new AppError(401, "REFRESH_TOKEN_REUSED", "Refresh token was already used; all sessions revoked.");
    }
    if (rotated.status !== "ok") {
      throw new AppError(401, "INVALID_REFRESH_TOKEN", "Refresh token is invalid or expired.");
    }
    if (rotated.user.status !== "ACTIVE") {
      throw new AppError(403, "ACCOUNT_SUSPENDED", "This account is suspended.");
    }

    const accessToken = await signAccessToken(
      { sub: rotated.user.id, email: rotated.user.email, role: rotated.user.role },
      {
        secret: this.cfg.JWT_SECRET,
        issuer: this.cfg.JWT_ISSUER,
        audience: this.cfg.JWT_AUDIENCE,
        accessTtlSeconds: this.cfg.ACCESS_TOKEN_TTL_SECONDS,
      },
    );

    return {
      user: toPublicUser(rotated.user),
      accessToken,
      refreshToken: newRefreshToken,
      expiresIn: this.cfg.ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  async logout(refreshToken: string): Promise<void> {
    await this.repo.revokeRefreshSessionByHash(hashRefreshToken(refreshToken));
  }

  async getCurrentUser(userId: string): Promise<PublicUser> {
    const user = await this.repo.findUserById(userId);
    if (!user) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    return toPublicUser(user);
  }

  private async issueTokens(user: Parameters<typeof toPublicUser>[0]): Promise<AuthResult> {
    const refreshToken = generateRefreshToken();
    const expiresAt = new Date(Date.now() + this.cfg.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

    await this.repo.createRefreshSession({
      id: randomUUID(),
      userId: user.id,
      tokenHash: hashRefreshToken(refreshToken),
      expiresAt,
    });

    const accessToken = await signAccessToken(
      { sub: user.id, email: user.email, role: user.role },
      {
        secret: this.cfg.JWT_SECRET,
        issuer: this.cfg.JWT_ISSUER,
        audience: this.cfg.JWT_AUDIENCE,
        accessTtlSeconds: this.cfg.ACCESS_TOKEN_TTL_SECONDS,
      },
    );

    return {
      user: toPublicUser(user),
      accessToken,
      refreshToken,
      expiresIn: this.cfg.ACCESS_TOKEN_TTL_SECONDS,
    };
  }
}
