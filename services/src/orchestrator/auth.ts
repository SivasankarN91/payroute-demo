import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Db } from './db.js';
import { ApiError, asyncHandler } from '../shared/http.js';
import { config } from './config.js';
import { getBrand, getBrandByApiKey, originAllowedByAnyBrand, type Brand } from './configRepo.js';
import { getBrandUser, getCustomer, getSession } from './identity.js';

/**
 * Who can call what:
 *   /manage/*    platform admins (Orchestration Console)   X-Admin-Token       admin origins
 *   /crm/*       a brand's CRM staff                       Bearer CRM session  admin origins (the platform hosts every CRM)
 *   /customer/*  a brand's end users (client portal)       Bearer session      that brand's allowed origins
 *   everything else = merchant API (brand server-to-server) X-Api-Key          that brand's allowed origins (if a browser)
 */
const ALLOWED_HEADERS = 'Content-Type, X-Api-Key, Idempotency-Key, X-Admin-Token, X-Operator, X-Request-Id, Authorization';
const EXPOSED_HEADERS = 'Idempotent-Replayed, X-Request-Id';

const startsWith = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
const platformHosted = (path: string) => startsWith(path, '/manage') || startsWith(path, '/crm');

function allowOrigin(res: Response, origin: string) {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Expose-Headers', EXPOSED_HEADERS);
  res.append('Vary', 'Origin');
}

/** If the call comes from a browser, its origin must be in `allowed`. */
export function checkOrigin(req: Request, res: Response, allowed: string[], who: string) {
  const origin = req.header('origin');
  if (!origin) return;
  if (!allowed.includes(origin)) throw new ApiError(403, 'ORIGIN_NOT_ALLOWED', `Origin ${origin} is not allowed for ${who}`);
  allowOrigin(res, origin);
}

/**
 * CORS preflight. A preflight carries no credentials, so for brand-facing paths we allow an origin
 * that ANY active brand lists; the real request is then checked against its own brand.
 */
export function corsPreflight(db: Db) {
  return asyncHandler(async (req, res, next) => {
    if (req.method !== 'OPTIONS') return next();
    const origin = req.header('origin');
    const ok = origin ? (platformHosted(req.path) ? config.adminOrigins.includes(origin) : await originAllowedByAnyBrand(db, origin)) : false;
    if (!ok) {
      res.status(403).json({ error: { code: 'ORIGIN_NOT_ALLOWED', message: `Origin ${origin ?? '(none)'} is not allowed` } });
      return;
    }
    allowOrigin(res, origin!);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', ALLOWED_HEADERS);
    res.setHeader('Access-Control-Max-Age', '600');
    res.status(204).end();
  });
}

/**
 * Merchant (brand) API authentication:
 *  - X-Api-Key identifies the brand (only its SHA-256 is stored)
 *  - a DISABLED brand is refused
 *  - browser calls must come from one of the brand's allowed origins (its production site URLs)
 */
export function merchantAuth(db: Db) {
  return asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const key = req.header('x-api-key');
    if (!key) throw new ApiError(401, 'API_KEY_REQUIRED', 'X-Api-Key header is required');
    const brand = await getBrandByApiKey(db, key);
    if (!brand) throw new ApiError(401, 'INVALID_API_KEY', 'API key is not valid');
    checkOrigin(req, res, brand.allowedOrigins, brand.name);
    if (brand.status !== 'ACTIVE') throw new ApiError(403, 'BRAND_DISABLED', `${brand.name} is disabled`);
    res.locals.brand = brand;
    next();
  });
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** Management API (Orchestration Console): X-Admin-Token, browser origin limited to the admin portals. */
export function adminAuth() {
  return (req: Request, res: Response, next: NextFunction) => {
    checkOrigin(req, res, config.adminOrigins, 'the management API');
    const token = req.header('x-admin-token');
    if (!token || !safeEqual(token, config.adminToken)) throw new ApiError(401, 'ADMIN_TOKEN_INVALID', 'Valid X-Admin-Token header required');
    res.locals.operator = (req.header('x-operator') || 'admin').slice(0, 40);
    next();
  };
}

const bearer = (req: Request) => {
  const h = req.header('authorization') ?? '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
};

async function activeBrand(db: Db, brandId: string): Promise<Brand> {
  const brand = await getBrand(db, brandId);
  if (!brand) throw new ApiError(401, 'SESSION_INVALID', 'Please sign in again');
  if (brand.status !== 'ACTIVE') throw new ApiError(403, 'BRAND_DISABLED', `${brand.name} is disabled`);
  return brand;
}

/** CRM API: a signed-in brand user. Everything they see is limited to their own brand. */
export function crmAuth(db: Db) {
  return asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    checkOrigin(req, res, config.adminOrigins, 'the CRM API');
    const token = bearer(req);
    const s = token ? await getSession(db, token, 'CRM') : null;
    if (!s) throw new ApiError(401, 'SESSION_INVALID', 'Please sign in to the CRM');
    const user = await getBrandUser(db, s.brandId, s.subjectId);
    if (!user || user.status !== 'ACTIVE') throw new ApiError(401, 'SESSION_INVALID', 'Please sign in to the CRM');
    res.locals.brand = await activeBrand(db, s.brandId);
    res.locals.user = user;
    res.locals.sessionToken = token;
    next();
  });
}

export function requireCrmAdmin(req: Request, res: Response, next: NextFunction) {
  if (res.locals.user?.role !== 'ADMIN') throw new ApiError(403, 'ADMIN_ROLE_REQUIRED', 'Only CRM admins can do this');
  next();
}

/** Customer API: a signed-in end user of one brand, calling from that brand's site. */
export function customerAuth(db: Db) {
  return asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const token = bearer(req);
    const s = token ? await getSession(db, token, 'CUSTOMER') : null;
    if (!s) throw new ApiError(401, 'SESSION_INVALID', 'Please sign in');
    const brand = await activeBrand(db, s.brandId);
    checkOrigin(req, res, brand.allowedOrigins, brand.name);
    const customer = await getCustomer(db, s.brandId, s.subjectId);
    if (!customer) throw new ApiError(401, 'SESSION_INVALID', 'Please sign in');
    if (customer.status !== 'ACTIVE') throw new ApiError(403, 'CUSTOMER_BLOCKED', 'This account is blocked. Please contact support.');
    res.locals.brand = brand;
    res.locals.customer = customer;
    res.locals.sessionToken = token;
    next();
  });
}
