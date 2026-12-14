// src/server/auth.ts
// Accès par code d'invitation : pas de comptes, pas de mots de passe à stocker.
// POST /api/login {code} -> jeton signé (HMAC) valable 7 jours, à renvoyer en "Authorization: Bearer ...".
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

const SECRET = process.env.SESSION_SECRET ?? "";
if (SECRET.length < 32) throw new Error("SESSION_SECRET manquant ou trop court (32 caractères minimum) dans .env");

const CODES = (process.env.INVITE_CODES ?? "").split(",").map((s) => s.trim()).filter(Boolean);
if (CODES.length === 0) throw new Error("INVITE_CODES manquant dans .env (codes séparés par des virgules)");

const sha = (s: string) => createHash("sha256").update(s).digest();
const sign = (payload: string) => createHmac("sha256", SECRET).update(payload).digest("base64url");

/** Renvoie un identifiant utilisateur stable (dérivé du code) si le code est valide, sinon null. */
export function checkInvite(code: string): string | null {
  const h = sha(code);
  const hit = CODES.find((c) => timingSafeEqual(sha(c), h)); // comparaison en temps constant
  return hit ? createHash("sha256").update(`uid:${hit}`).digest("hex").slice(0, 12) : null;
}

export function issueToken(uid: string, ttlMs = 7 * 24 * 3600 * 1000): string {
  const payload = Buffer.from(JSON.stringify({ uid, exp: Date.now() + ttlMs })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

function verifyToken(token: string): string | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(sign(payload));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const { uid, exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { uid?: unknown; exp?: unknown };
    return typeof uid === "string" && typeof exp === "number" && exp > Date.now() ? uid : null;
  } catch {
    return null;
  }
}

/** Middleware : place l'identifiant dans res.locals.userId ou répond 401. */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization ?? "";
  const uid = header.startsWith("Bearer ") ? verifyToken(header.slice(7)) : null;
  if (!uid) {
    res.status(401).json({ error: "Connexion requise." });
    return;
  }
  res.locals.userId = uid;
  next();
}