import crypto from 'crypto';
import type {
  AccountLicenseSnapshot,
  BillingCycle,
  LicenseBeaconStatus,
  LicenseLifecycleState,
  LicensePlanId
} from '../lib/licensing.js';

export interface SignedEntitlementClaims {
  v: 2;
  alg: 'ES256';
  kid: string;
  userId: string;
  email: string;
  licenseId: string | null;
  licenseKeyMasked: string | null;
  lifecycleState: LicenseLifecycleState;
  plan: LicensePlanId;
  billingCycle: BillingCycle;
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
  beaconStatus: LicenseBeaconStatus;
  maxDevices: number;
  issuedAt: string;
  serverTime: string;
  offlineGraceUntil: string | null;
}

interface SigningKeyMaterial {
  privateKey: crypto.KeyObject;
  publicKey: crypto.KeyObject;
  publicKeyPem: string;
  keyId: string;
  isEphemeral: boolean;
}

let cachedKeyMaterial: SigningKeyMaterial | null = null;

function decodePemFromEnv(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes('-----BEGIN ')) {
    return trimmed.replace(/\\n/g, '\n');
  }
  // Allow base64-encoded PEM in environment variables
  try {
    const decoded = Buffer.from(trimmed, 'base64').toString('utf8').trim();
    if (decoded.includes('-----BEGIN ')) {
      return decoded;
    }
  } catch {
    // Fall through
  }
  return trimmed;
}

function computeKeyId(publicKey: crypto.KeyObject): string {
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(der).digest('hex').slice(0, 16);
}

function loadOrGenerateSigningKeys(): SigningKeyMaterial {
  if (cachedKeyMaterial) {
    return cachedKeyMaterial;
  }

  const configuredPrivate = (process.env.LICENSE_SIGNING_PRIVATE_KEY || '').trim();
  if (configuredPrivate) {
    const privatePem = decodePemFromEnv(configuredPrivate);
    const privateKey = crypto.createPrivateKey(privatePem);
    const publicKey = crypto.createPublicKey(privateKey);
    const publicKeyPem = String(publicKey.export({ type: 'spki', format: 'pem' })).trim();
    cachedKeyMaterial = {
      privateKey,
      publicKey,
      publicKeyPem,
      keyId: computeKeyId(publicKey),
      isEphemeral: false
    };
    return cachedKeyMaterial;
  }

  // Ephemeral in-memory ECDSA P-256 keypair when no persistent key is configured (dev/preview/tests).
  // Private key stays strictly in server RAM and is NEVER written to disk or sent to clients.
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1'
  });
  const publicKeyPem = String(publicKey.export({ type: 'spki', format: 'pem' })).trim();
  cachedKeyMaterial = {
    privateKey,
    publicKey,
    publicKeyPem,
    keyId: computeKeyId(publicKey),
    isEphemeral: true
  };
  return cachedKeyMaterial;
}

/**
 * Allows automated tests to reset or inject a deterministic test keypair cleanly.
 */
export function resetSigningKeyCacheForTests(): void {
  cachedKeyMaterial = null;
}

export function getLicensePublicKeyInfo(): {
  publicKeyPem: string;
  keyId: string;
  alg: 'ES256';
  isEphemeral: boolean;
} {
  const material = loadOrGenerateSigningKeys();
  return {
    publicKeyPem: material.publicKeyPem,
    keyId: material.keyId,
    alg: 'ES256',
    isEphemeral: material.isEphemeral
  };
}

export function buildSignedEntitlementClaims(
  snapshot: AccountLicenseSnapshot,
  options: {
    issuedAt: string;
    offlineGraceUntil: string | null;
    paymentVerified: boolean;
    approved: boolean;
  }
): SignedEntitlementClaims {
  const { keyId } = loadOrGenerateSigningKeys();
  return {
    v: 2,
    alg: 'ES256',
    kid: keyId,
    userId: snapshot.userId,
    email: snapshot.email,
    licenseId: snapshot.licenseId,
    licenseKeyMasked: snapshot.licenseKeyMasked,
    lifecycleState: snapshot.lifecycleState,
    plan: snapshot.plan,
    billingCycle: snapshot.billingCycle,
    priceInr: snapshot.priceInr,
    paymentVerified: options.paymentVerified,
    approved: options.approved,
    startsAt: snapshot.startsAt,
    expiresAt: snapshot.expiresAt,
    trialStart: snapshot.trialStart,
    trialEnd: snapshot.trialEnd,
    trialActive: Boolean(snapshot.trialActive),
    isDeveloper: Boolean(snapshot.isDeveloper),
    workspaceCount: snapshot.workspaceCount,
    beaconStatus: snapshot.beacon?.status || 'not_applicable',
    maxDevices: snapshot.beacon?.maxDevices || snapshot.entitlements?.maxDevices || 1,
    issuedAt: options.issuedAt,
    serverTime: snapshot.serverTime || options.issuedAt,
    offlineGraceUntil: options.offlineGraceUntil
  };
}

/**
 * Produces an asymmetrically signed ECDSA P-256 (ES256 / IEEE P1363) entitlement token:
 *   v2.<base64url(claimsJson)>.<base64url(64-byte-ecdsa-signature)>
 * Verifiable offline in WebCrypto (browser) and Node crypto (Electron) using ONLY the public key.
 */
export function signEntitlementToken(claims: SignedEntitlementClaims): string {
  const { privateKey } = loadOrGenerateSigningKeys();
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const signingInput = `v2.${payloadB64}`;
  const signature = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363'
  });
  return `${signingInput}.${signature.toString('base64url')}`;
}

export function verifyEntitlementTokenServer(
  token: string,
  overridePublicKeyPem?: string
): { valid: boolean; claims?: SignedEntitlementClaims; error?: string } {
  if (typeof token !== 'string') {
    return { valid: false, error: 'Missing token.' };
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v2' || !parts[1] || !parts[2]) {
    return { valid: false, error: 'Malformed entitlement token.' };
  }

  try {
    const publicKey = overridePublicKeyPem
      ? crypto.createPublicKey(decodePemFromEnv(overridePublicKeyPem))
      : loadOrGenerateSigningKeys().publicKey;
    const signingInput = `v2.${parts[1]}`;
    const sigBuf = Buffer.from(parts[2], 'base64url');
    if (sigBuf.length !== 64) {
      return { valid: false, error: 'Invalid ECDSA signature length.' };
    }

    const ok = crypto.verify(
      'sha256',
      Buffer.from(signingInput, 'utf8'),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      sigBuf
    );
    if (!ok) {
      return { valid: false, error: 'Invalid cryptographic signature.' };
    }

    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as SignedEntitlementClaims;
    if (!claims || claims.v !== 2 || claims.alg !== 'ES256' || !claims.userId) {
      return { valid: false, error: 'Invalid entitlement claims.' };
    }
    return { valid: true, claims };
  } catch (err: any) {
    return { valid: false, error: err?.message || 'Verification failed.' };
  }
}
