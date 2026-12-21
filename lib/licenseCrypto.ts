/**
 * Browser & Node isomorphic asymmetric license entitlement verifier (ECDSA P-256 / SHA-256).
 *
 * SECURITY PROPERTIES:
 * - Contains ONLY public-key verification logic; private signing key NEVER leaves the server.
 * - Verifies cryptographically signed `v2.<payload>.<sig>` tokens using Web Crypto API.
 * - Reconstructs authoritative license entitlements strictly from verified signed claims.
 * - Rejects forged, tampered, expired, unpaid/unapproved, wrong-user, or clock-rolled-back tokens.
 */

export interface VerifiedEntitlementClaims {
  v: 2;
  alg: 'ES256';
  kid: string;
  userId: string;
  email: string;
  licenseId: string | null;
  licenseKeyMasked: string | null;
  lifecycleState:
    | 'no_paid_license'
    | 'pending_activation'
    | 'active_monthly'
    | 'active_yearly'
    | 'active_lifetime'
    | 'expired'
    | 'cancelled'
    | 'revoked'
    | 'trial';
  plan: 'none' | 'trial' | 'standard' | 'professional';
  billingCycle: 'monthly' | 'yearly' | 'lifetime' | 'trial' | null;
  priceInr: number | null;
  paymentVerified: boolean;
  approved: boolean;
  startsAt: string | null;
  expiresAt: string | null;
  trialStart: string | null;
  trialEnd: string | null;
  trialActive: boolean;
  isDeveloper: boolean;
  workspaceCount: number;
  beaconStatus: 'authorized' | 'transfer_required' | 'revoked' | 'not_applicable';
  maxDevices: number;
  issuedAt: string;
  serverTime: string;
  offlineGraceUntil: string | null;
}

export type EntitlementVerifyFailureReason =
  | 'missing_public_key'
  | 'malformed_token'
  | 'invalid_signature'
  | 'user_mismatch'
  | 'clock_tampered'
  | 'payment_unverified'
  | 'approval_unverified'
  | 'inactive_license'
  | 'license_expired'
  | 'offline_grace_expired';

export interface VerifyEntitlementResult {
  valid: boolean;
  reason?: EntitlementVerifyFailureReason;
  claims?: VerifiedEntitlementClaims;
}

const CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000; // 5 minutes tolerance for minor NTP drift

// In-memory runtime public key (fetched from /api/license/public-key when build-time key isn't pinned).
// NEVER read from localStorage so an attacker cannot swap in their own public key.
let runtimePublicKeyPem: string | null = null;
let lastObservedServerOrRuntimeMs = 0;

function getBuildTimePinnedPublicKeyPem(): string | null {
  try {
    const metaEnv = (import.meta as any)?.env;
    const viteVal = typeof metaEnv?.VITE_LICENSE_PUBLIC_KEY === 'string' ? metaEnv.VITE_LICENSE_PUBLIC_KEY.trim() : '';
    if (viteVal) return normalizePem(viteVal);
  } catch {
    // Non-Vite Node runtime
  }
  try {
    if (typeof process !== 'undefined' && process?.env) {
      const envVal = (process.env.VITE_LICENSE_PUBLIC_KEY || process.env.LICENSE_PUBLIC_KEY || '').trim();
      if (envVal) return normalizePem(envVal);
    }
  } catch {
    // Browser without process
  }
  return null;
}

export function normalizePem(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('-----BEGIN ')) {
    return trimmed.replace(/\\n/g, '\n');
  }
  try {
    const decoded = base64ToUtf8(trimmed).trim();
    if (decoded.includes('-----BEGIN ')) {
      return decoded;
    }
  } catch {
    // Ignore decode failure
  }
  return trimmed;
}

/**
 * Sets the in-memory public verification key fetched from the trusted backend.
 * If a build-time pinned public key is configured via VITE_LICENSE_PUBLIC_KEY,
 * the pinned key takes precedence and cannot be overridden at runtime.
 */
export function setRuntimeLicensePublicKey(pem: string | null): void {
  if (!pem) {
    runtimePublicKeyPem = null;
    return;
  }
  const normalized = normalizePem(pem);
  if (normalized.includes('-----BEGIN PUBLIC KEY-----')) {
    runtimePublicKeyPem = normalized;
  }
}

export function getTrustedLicensePublicKeyPem(): string | null {
  return getBuildTimePinnedPublicKeyPem() || runtimePublicKeyPem;
}

export function recordObservedClockMs(ms: number): void {
  if (Number.isFinite(ms) && ms > lastObservedServerOrRuntimeMs) {
    lastObservedServerOrRuntimeMs = ms;
  }
}

export function resetClockWatermarkForTests(): void {
  lastObservedServerOrRuntimeMs = 0;
}

let inFlightKeyPromise: Promise<string | null> | null = null;

/**
 * Ensures the trusted ECDSA public verification key is loaded in memory.
 * Uses build-time pinned key first; otherwise fetches once from GET /api/license/public-key.
 */
export async function ensureLicensePublicKeyLoaded(baseUrl: string = ''): Promise<string | null> {
  const existing = getTrustedLicensePublicKeyPem();
  if (existing) return existing;

  if (typeof fetch !== 'function') return null;

  if (inFlightKeyPromise) {
    return inFlightKeyPromise;
  }

  inFlightKeyPromise = (async () => {
    try {
      const endpoint = `${baseUrl.replace(/\/+$/, '')}/api/license/public-key`;
      const resp = await fetch(endpoint, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' }
      });
      if (!resp.ok) return null;
      const data = await resp.json();
      if (data?.success && typeof data.publicKeyPem === 'string') {
        setRuntimeLicensePublicKey(data.publicKeyPem);
        return getTrustedLicensePublicKeyPem();
      }
      return null;
    } catch {
      return null;
    } finally {
      inFlightKeyPromise = null;
    }
  })();

  return inFlightKeyPromise;
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function base64UrlToBytes(b64Url: string): Uint8Array {
  const padded = b64Url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64Url.length % 4)) % 4);
  return base64ToBytes(padded);
}

function base64ToUtf8(b64: string): string {
  const bytes = base64ToBytes(b64);
  return new TextDecoder().decode(bytes);
}

function spkiPemToDer(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN PUBLIC KEY-----/g, '')
    .replace(/-----END PUBLIC KEY-----/g, '')
    .replace(/\s+/g, '');
  return base64ToBytes(body);
}

const importedKeyCache = new Map<string, CryptoKey>();

async function importEcdsaPublicKey(spkiPem: string): Promise<CryptoKey> {
  const cached = importedKeyCache.get(spkiPem);
  if (cached) return cached;

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API is unavailable in this runtime.');
  }

  const der = spkiPemToDer(spkiPem);
  const key = await subtle.importKey(
    'spki',
    der.buffer.slice(der.byteOffset, der.byteOffset + der.byteLength) as ArrayBuffer,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify']
  );
  importedKeyCache.set(spkiPem, key);
  return key;
}

function isPaidLifecycle(state: string): boolean {
  return state === 'active_monthly' || state === 'active_yearly' || state === 'active_lifetime';
}

/**
 * Cryptographically verifies a server-signed entitlement token (`v2.<payload>.<sig>`).
 *
 * When `allowInactive` is true (used for online status snapshots representing expired/revoked states),
 * the signature and user binding are still strictly verified, while inactive lifecycle states
 * are returned with `valid: true` so the UI can accurately show the expired/revoked state.
 * For offline authorization (`allowInactive: false`, default), ONLY active paid/trial/developer
 * entitlements within their expiry & offline grace window are accepted.
 */
export async function verifySignedEntitlementToken(
  token: string | null | undefined,
  expectedUserId: string,
  options?: {
    publicKeyPem?: string | null;
    nowMs?: number;
    lastObservedMs?: number;
    allowInactive?: boolean;
    enforceOfflineGrace?: boolean;
  }
): Promise<VerifyEntitlementResult> {
  if (!token || typeof token !== 'string') {
    return { valid: false, reason: 'malformed_token' };
  }

  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v2' || !parts[1] || !parts[2]) {
    return { valid: false, reason: 'malformed_token' };
  }

  const publicKeyPem = options?.publicKeyPem ? normalizePem(options.publicKeyPem) : getTrustedLicensePublicKeyPem();
  if (!publicKeyPem || !publicKeyPem.includes('-----BEGIN PUBLIC KEY-----')) {
    return { valid: false, reason: 'missing_public_key' };
  }

  let claims: VerifiedEntitlementClaims;
  try {
    const cryptoKey = await importEcdsaPublicKey(publicKeyPem);
    const sigBytes = base64UrlToBytes(parts[2]);
    if (sigBytes.length !== 64) {
      return { valid: false, reason: 'invalid_signature' };
    }

    const signingInputBytes = new TextEncoder().encode(`v2.${parts[1]}`);
    const sigBuffer = sigBytes.buffer.slice(sigBytes.byteOffset, sigBytes.byteOffset + sigBytes.byteLength) as ArrayBuffer;
    const verified = await globalThis.crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      cryptoKey,
      sigBuffer,
      signingInputBytes
    );

    if (!verified) {
      return { valid: false, reason: 'invalid_signature' };
    }

    const payloadBytes = base64UrlToBytes(parts[1]);
    claims = JSON.parse(new TextDecoder().decode(payloadBytes)) as VerifiedEntitlementClaims;
    if (!claims || claims.v !== 2 || claims.alg !== 'ES256' || !claims.userId) {
      return { valid: false, reason: 'malformed_token' };
    }
  } catch {
    return { valid: false, reason: 'invalid_signature' };
  }

  if (!expectedUserId || claims.userId !== expectedUserId) {
    return { valid: false, reason: 'user_mismatch', claims };
  }

  const nowMs = typeof options?.nowMs === 'number' ? options.nowMs : Date.now();
  const issuedAtMs = Date.parse(claims.issuedAt || claims.serverTime || '');
  if (Number.isNaN(issuedAtMs)) {
    return { valid: false, reason: 'malformed_token', claims };
  }

  // Clock rollback protection: reject if local clock was set backward before server token issuance
  if (nowMs < issuedAtMs - CLOCK_SKEW_TOLERANCE_MS) {
    return { valid: false, reason: 'clock_tampered', claims };
  }
  const highWaterMs = Math.max(lastObservedServerOrRuntimeMs, options?.lastObservedMs || 0);
  if (highWaterMs > 0 && nowMs < highWaterMs - CLOCK_SKEW_TOLERANCE_MS) {
    return { valid: false, reason: 'clock_tampered', claims };
  }

  // Advance monotonic watermark using trusted server time / current non-rolled-back clock
  recordObservedClockMs(Math.max(issuedAtMs, nowMs));

  if (options?.allowInactive) {
    return { valid: true, claims };
  }

  // Strict authorization checks for active offline/runtime use
  if (!claims.isDeveloper) {
    if (isPaidLifecycle(claims.lifecycleState)) {
      if (claims.paymentVerified !== true) {
        return { valid: false, reason: 'payment_unverified', claims };
      }
      if (claims.approved !== true) {
        return { valid: false, reason: 'approval_unverified', claims };
      }
    } else if (claims.lifecycleState !== 'trial') {
      return { valid: false, reason: 'inactive_license', claims };
    }

    if (claims.billingCycle !== 'lifetime' && claims.expiresAt) {
      const expMs = Date.parse(claims.expiresAt);
      if (Number.isNaN(expMs) || nowMs >= expMs) {
        return { valid: false, reason: 'license_expired', claims };
      }
    }

    if (claims.lifecycleState === 'trial') {
      const trialEndIso = claims.trialEnd || claims.expiresAt;
      if (!trialEndIso) {
        return { valid: false, reason: 'license_expired', claims };
      }
      const trialEndMs = Date.parse(trialEndIso);
      if (Number.isNaN(trialEndMs) || nowMs >= trialEndMs) {
        return { valid: false, reason: 'license_expired', claims };
      }
    }
  }

  if (options?.enforceOfflineGrace !== false) {
    if (!claims.offlineGraceUntil) {
      return { valid: false, reason: 'offline_grace_expired', claims };
    }
    const graceMs = Date.parse(claims.offlineGraceUntil);
    if (Number.isNaN(graceMs) || nowMs >= graceMs) {
      return { valid: false, reason: 'offline_grace_expired', claims };
    }
  }

  return { valid: true, claims };
}
