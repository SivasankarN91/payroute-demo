import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Db } from './db.js';
import { ApiError, asyncHandler } from '../shared/http.js';
import { config } from './config.js';
import { getBrandByApiKey, originAllowedByAnyBrand } from './configRepo.js';

const ALLOWED_HEADERS = 'Content-Type, X-Api-Key, Idempotency-Key, X-Admin-Token, X-Operator, X-Request-Id';
const EXPOSED_HEADERS = 'Idempotent-Replayed, X-Request-Id';

const isManagementPath = (path: string) => path.startsWith('/manage');

function allowOrigin(res: Response, origin: string) {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Expose-Headers', EXPOSED_HEADERS);
  res.append('Vary', 'Origin');
}

/**
 * CORS preflight. A preflight never carries the API key, so for the merchant API we allow an
 * origin that ANY active brand lists; the real request is then checked against its own brand.
 */
export function corsPreflight(db: Db) {
  return asyncHandler(async (req, res, next) => {
    if (req.method !== 'OPTIONS') return next();
    const origin = req.header('origin');
    const ok = origin
      ? isManagementPath(req.path)
        ? config.adminOrigins.includes(origin)
        : await originAllowedByAnyBrand(db, origin)
      : false;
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
 *  - if the call comes from a browser (Origin header), the origin must be one of the brand's
 *    allowed origins: the brand's production site URL(s) configured in the console
 */
export function merchantAuth(db: Db) {
  return asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const key = req.header('x-api-key');
    if (!key) throw new ApiError(401, 'API_KEY_REQUIRED', 'X-Api-Key header is required');
    const brand = await getBrandByApiKey(db, key);
    if (!brand) throw new ApiError(401, 'INVALID_API_KEY', 'API key is not valid');
    const origin = req.header('origin');
    if (origin) {
      if (!brand.allowedOrigins.includes(origin)) {
        throw new ApiError(403, 'ORIGIN_NOT_ALLOWED', `Origin ${origin} is not in ${brand.name}'s allowed origins`);
      }
      allowOrigin(res, origin);
    }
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

/** Management API (console + back office): X-Admin-Token, browser origin limited to the admin portals. */
export function adminAuth() {
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.header('origin');
    if (origin) {
      if (!config.adminOrigins.includes(origin)) throw new ApiError(403, 'ORIGIN_NOT_ALLOWED', `Origin ${origin} may not call the management API`);
      allowOrigin(res, origin);
    }
    const token = req.header('x-admin-token');
    if (!token || !safeEqual(token, config.adminToken)) throw new ApiError(401, 'ADMIN_TOKEN_INVALID', 'Valid X-Admin-Token header required');
    res.locals.operator = (req.header('x-operator') || 'admin').slice(0, 40);
    next();
  };
}
