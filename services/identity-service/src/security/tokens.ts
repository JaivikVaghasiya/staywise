import { createHash, randomBytes } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import type { Role } from "../domain/types.js";

export interface AccessTokenClaims {
  sub: string;
  email: string;
  role: Role;
}

export interface TokenConfig {
  secret: string;
  issuer: string;
  audience: string;
  accessTtlSeconds: number;
}

function getKey(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

export async function signAccessToken(claims: AccessTokenClaims, cfg: TokenConfig): Promise<string> {
  return new SignJWT({ email: claims.email, role: claims.role })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(claims.sub)
    .setIssuer(cfg.issuer)
    .setAudience(cfg.audience)
    .setIssuedAt()
    .setExpirationTime(`${cfg.accessTtlSeconds}s`)
    .sign(getKey(cfg.secret));
}

export async function verifyAccessToken(token: string, cfg: Omit<TokenConfig, "accessTtlSeconds">): Promise<AccessTokenClaims> {
  const { payload } = await jwtVerify(token, getKey(cfg.secret), {
    issuer: cfg.issuer,
    audience: cfg.audience,
  });

  if (typeof payload.sub !== "string" || typeof payload.email !== "string" || typeof payload.role !== "string") {
    throw new Error("Invalid access token claims");
  }

  return {
    sub: payload.sub,
    email: payload.email,
    role: payload.role as Role,
  };
}

export function generateRefreshToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
