import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Permission } from '@tm/shared';
import { PERMISSIONS } from '@tm/shared';
import { findSession, sessionCookieOptions, touchSession, type SessionRow } from '../services/sessions';
import { MFA_REQUIRED_RANK, type Effective } from '../services/permissions';
import { forbidden, HttpError, unauthorized } from '../errors';
import { ipPrefix, safeEqual } from '../crypto';

/**
 * Varje route MÅSTE deklarera sin åtkomstnivå i config.access.
 * Servern vägrar starta om någon route saknar deklaration.
 *  - 'public'          : ingen inloggning (inloggning, registrering, hälsokontroll)
 *  - 'authenticated'   : inloggad användare (även om personen ännu inte är verifierad)
 *  - 'verified'        : inloggad och fysiskt verifierad av en administratör
 *  - { permission }    : inloggad + behörigheten (kontrolleras mot effektiva behörigheter)
 * allowIncompleteAccount: route får användas även när lösenordsbyte eller MFA-aktivering krävs.
 */
export type Access = 'public' | 'authenticated' | 'verified' | { permission: Permission };

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: Access;
    allowIncompleteAccount?: boolean;
  }
  interface FastifyRequest {
    auth: { session: SessionRow; eff: Effective } | null;
    /** Klientens IP-nät (/24 eller /48), krypterat. Klartext lämnar aldrig minnet. */
    ipSealed: Buffer | null;
  }
}

export interface RegisteredRoute { method: string; url: string; access: Access }

export default fp(async function authPlugin(app: FastifyInstance) {
  const { config: cfg, permissionService } = app.deps;
  const routes: RegisteredRoute[] = [];
  app.decorate('registeredRoutes', routes);
  app.decorateRequest('auth', null);
  app.decorateRequest('ipSealed', null);

  app.addHook('onRoute', (route) => {
    const access = route.config?.access;
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    if (methods.every((m) => m === 'HEAD' || m === 'OPTIONS')) return;
    if (!access) {
      throw new Error(`Route ${methods.join(',')} ${route.url} saknar config.access – alla routes måste deklarera åtkomst`);
    }
    if (typeof access === 'object' && !(access.permission in PERMISSIONS)) {
      throw new Error(`Route ${route.url} använder okänd behörighet ${access.permission}`);
    }
    for (const m of methods) if (m !== 'HEAD') routes.push({ method: m, url: route.url, access });
  });

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const net = ipPrefix(req.ip);
    req.ipSealed = net ? app.deps.cipher.encrypt(net) : null;
    const access = req.routeOptions.config?.access;
    if (!access) {
      // Okänd route (404) – inget att skydda, men aldrig en öppning.
      if (req.routeOptions.url) throw forbidden();
      return;
    }

    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (mutating) {
      // Ursprungskontroll: webbläsare skickar Origin vid POST/PATCH/DELETE.
      const origin = req.headers.origin;
      if (origin && origin !== cfg.PUBLIC_ORIGIN) throw forbidden('Otillåtet ursprung');
    }

    const token = req.cookies[cfg.cookieName];
    if (token) {
      const session = await findSession(app.sql, token);
      if (session && session.status === 'aktiv') {
        const eff = await permissionService.get(session.userId, session.permVersion);
        req.auth = { session, eff };
        // En ihågkommen session förlängs, och kakan med den.
        const extended = await touchSession(app.sql, session).catch(() => false);
        if (extended) reply.setCookie(cfg.cookieName, token, sessionCookieOptions(cfg.secureCookies, true));
      } else {
        reply.clearCookie(cfg.cookieName, { path: '/' });
      }
    }

    if (access === 'public') return;
    if (!req.auth) throw unauthorized();

    if (mutating) {
      const sent = req.headers['x-csrf-token'];
      if (typeof sent !== 'string' || !safeEqual(sent, req.auth.session.csrfToken)) {
        throw new HttpError(403, 'csrf', 'Ogiltig säkerhetstoken. Ladda om sidan och försök igen.');
      }
    }

    if (!req.routeOptions.config.allowIncompleteAccount) {
      if (req.auth.session.mustChangePassword) {
        throw new HttpError(403, 'byt_losenord', 'Du måste byta lösenord innan du fortsätter.');
      }
      if (req.auth.eff.rank >= MFA_REQUIRED_RANK && !req.auth.session.mfaVerified) {
        throw new HttpError(403, 'mfa_kravs', 'Din roll kräver tvåstegsverifiering. Aktivera den under Inställningar → Säkerhet.');
      }
    }

    if (access === 'verified' && !req.auth.eff.verified) {
      throw new HttpError(403, 'ej_verifierad', 'Du behöver verifieras på plats av en administratör.');
    }
    if (typeof access === 'object' && !req.auth.eff.permissions.includes(access.permission)) {
      throw forbidden();
    }
  });
});

declare module 'fastify' {
  interface FastifyInstance {
    registeredRoutes: RegisteredRoute[];
  }
}

/** Hjälp för handlers: garanterar inloggad användare. */
export function requireAuth(req: FastifyRequest) {
  if (!req.auth) throw unauthorized();
  return req.auth;
}

export function hasPermission(req: FastifyRequest, p: Permission) {
  return !!req.auth?.eff.permissions.includes(p);
}
