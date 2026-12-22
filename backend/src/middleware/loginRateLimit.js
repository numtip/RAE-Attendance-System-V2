const { HttpError } = require('../utils/httpError');

const DEFAULT_MAX = 60;
const DEFAULT_WINDOW_MS = 60 * 1000;
const MAX_KEYS = 10_000;

/**
 * Per-IP rate limit for the password login endpoint. The per-account lockout in
 * authService stops repeated guesses against one account; this stops a single
 * address from spraying many accounts. In-memory and single-process, so a
 * multi-instance deployment needs a shared store to be fully effective.
 */
function createLoginRateLimiter({
  max = DEFAULT_MAX,
  windowMs = DEFAULT_WINDOW_MS,
  now = () => Date.now(),
} = {}) {
  if (!Number.isInteger(max) || max <= 0 || !Number.isInteger(windowMs) || windowMs <= 0) {
    return function misconfiguredLoginRateLimit(_req, _res, next) {
      next(new HttpError(503, 'CONFIG_ERROR', 'Login rate limit configuration is invalid'));
    };
  }

  const buckets = new Map();

  return function loginRateLimit(req, _res, next) {
    const at = now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= at) buckets.delete(key);
    }

    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    const bucket = buckets.get(key);

    if (bucket) {
      if (bucket.count >= max) {
        next(new HttpError(429, 'RATE_LIMITED', 'Too many sign-in attempts', {
          retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - at) / 1000)),
        }));
        return;
      }
      bucket.count += 1;
      next();
      return;
    }

    if (buckets.size >= MAX_KEYS) {
      next(new HttpError(429, 'RATE_LIMITED', 'Too many sign-in attempts', {
        retryAfterSeconds: Math.max(1, Math.ceil(windowMs / 1000)),
      }));
      return;
    }

    buckets.set(key, { count: 1, resetAt: at + windowMs });
    next();
  };
}

module.exports = { createLoginRateLimiter, DEFAULT_MAX, DEFAULT_WINDOW_MS };
