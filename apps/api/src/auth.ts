import { timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PlatformConfig } from '@learning-labs/contracts';
import type { Repositories } from '@learning-labs/database';
import { ApiError } from './errors';

export type AuthUser = { id: string; email: string; displayName: string };

declare module 'fastify' {
  interface FastifyRequest { user: AuthUser }
}

const safeEqual = (a: string, b: string): boolean => {
  const ba = Buffer.from(a); const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};
const EMAIL = /^[^\s@<>]{1,64}@[^\s@<>]{1,190}$/;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Frontière de confiance :
 * - dev   : identité locale fixe ; AUCUN en-tête client n'est lu.
 * - proxy : l'identité n'est acceptée que si la requête porte le secret partagé que SEUL le proxy
 *           connaît (et, si configuré, provient d'une IP de proxy autorisée). Un en-tête d'identité
 *           envoyé directement par un navigateur, sans le secret, est rejeté.
 */
export function createAuthHook(cfg: PlatformConfig, repos: Repositories) {
  return async function authenticate(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
    if (cfg.auth.mode === 'dev') {
      if (cfg.nodeEnv === 'production') throw new ApiError(401, 'UNAUTHENTICATED', 'Authentification non configurée');
      req.user = repos.users.upsert(`dev:${cfg.auth.devUserEmail}`, cfg.auth.devUserEmail, cfg.auth.devUserName);
      return;
    }
    const secret = cfg.auth.proxySharedSecret;
    if (!secret) throw new ApiError(401, 'UNAUTHENTICATED', 'Authentification non configurée');
    if (cfg.auth.trustedProxyIps.length > 0 && !cfg.auth.trustedProxyIps.includes(req.socket.remoteAddress ?? '')) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Source non autorisée');
    }
    const provided = first(req.headers[cfg.auth.proxySecretHeader]);
    if (!provided || !safeEqual(provided, secret)) throw new ApiError(401, 'UNAUTHENTICATED', 'Authentification requise');
    const email = first(req.headers[cfg.auth.proxyUserHeader])?.trim().toLowerCase();
    if (!email || !EMAIL.test(email)) throw new ApiError(401, 'UNAUTHENTICATED', 'Identité absente ou invalide');
    req.user = repos.users.upsert(`proxy:${email}`, email, email.split('@')[0]!);
  };
}
