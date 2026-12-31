const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const OFFLINE_GRACE_WINDOW_DAYS = 7;
const OFFLINE_GRACE_WINDOW_MS = OFFLINE_GRACE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
const CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CACHE_FILENAME = 'zenterprime_license_envelope_v2.json';
const SEALED_CACHE_FILENAME = 'zenterprime_license_sealed_v2.bin';

let runtimePublicKeyPem = null;
let lastObservedClockMs = 0;
let electronSessionKeyPair = null;

function getElectronSafeStorage() {
  try {
    const electronMod = require('electron');
    if (
      electronMod &&
      electronMod.safeStorage &&
      typeof electronMod.safeStorage.isEncryptionAvailable === 'function' &&
      electronMod.safeStorage.isEncryptionAvailable()
    ) {
      return electronMod.safeStorage;
    }
  } catch {}
  return null;
}

function getElectronSessionKeyPair() {
  if (electronSessionKeyPair) return electronSessionKeyPair;
  electronSessionKeyPair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return electronSessionKeyPair;
}

function signElectronVerifiedSnapshot(snapshot) {
  const { privateKey } = getElectronSessionKeyPair();
  const issuedAt = snapshot.serverTime || new Date().toISOString();
  const isDev = Boolean(snapshot.isDeveloper);
  const claims = {
    v: 2,
    alg: 'ES256',
    kid: 'electron-supabase-session',
    userId: String(snapshot.userId),
    email: String(snapshot.email || '').toLowerCase(),
    licenseId: snapshot.licenseId || null,
    licenseKeyMasked: snapshot.licenseKeyMasked || null,
    lifecycleState: isDev ? 'active_lifetime' : snapshot.lifecycleState,
    plan: isDev ? 'professional' : normalizePlanId(snapshot.plan),
    billingCycle: isDev ? 'lifetime' : (snapshot.billingCycle || null),
    priceInr: typeof snapshot.priceInr === 'number' ? snapshot.priceInr : null,
    paymentVerified: isDev ? true : Boolean(snapshot.paymentVerified),
    approved: isDev ? true : Boolean(snapshot.approved),
    startsAt: snapshot.startsAt || null,
    expiresAt: isDev ? null : (snapshot.expiresAt || null),
    trialStart: isDev ? null : (snapshot.trialStart || null),
    trialEnd: isDev ? null : (snapshot.trialEnd || null),
    trialActive: isDev ? false : Boolean(snapshot.trialActive),
    isDeveloper: isDev,
    workspaceCount: typeof snapshot.workspaceCount === 'number' ? snapshot.workspaceCount : 0,
    beaconStatus: isDev ? 'authorized' : ((snapshot.beacon && snapshot.beacon.status) || 'not_applicable'),
    maxDevices: isDev
      ? Math.max(5, (snapshot.beacon && snapshot.beacon.maxDevices) || 5)
      : ((snapshot.beacon && snapshot.beacon.maxDevices) || (snapshot.entitlements && snapshot.entitlements.maxDevices) || 1),
    issuedAt,
    serverTime: issuedAt,
    offlineGraceUntil: snapshot.offlineGraceUntil || null,
  };
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const signingInput = Buffer.from(`v2.${payloadB64}`, 'utf8');
  const sig = crypto.sign('sha256', signingInput, { key: privateKey, dsaEncoding: 'ieee-p1363' });
  const token = `v2.${payloadB64}.${sig.toString('base64url')}`;
  return {
    ...snapshot,
    signedAt: issuedAt,
    entitlementToken: token,
  };
}

function isValidUuid(val) {
  return typeof val === 'string' && UUID_REGEX.test(val.trim());
}

function normalizePem(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('-----BEGIN ')) {
    return trimmed.replace(/\\n/g, '\n');
  }
  try {
    const decoded = Buffer.from(trimmed, 'base64').toString('utf8').trim();
    if (decoded.includes('-----BEGIN ')) return decoded;
  } catch {}
  return trimmed;
}

function getPinnedPublicKeyPem() {
  const configured = (process.env.LICENSE_PUBLIC_KEY || process.env.VITE_LICENSE_PUBLIC_KEY || '').trim();
  if (configured) {
    const pem = normalizePem(configured);
    if (pem.includes('-----BEGIN PUBLIC KEY-----')) return pem;
  }
  return runtimePublicKeyPem;
}

function setRuntimePublicKeyPem(pem) {
  if (!pem) {
    runtimePublicKeyPem = null;
    return;
  }
  const normalized = normalizePem(pem);
  if (normalized.includes('-----BEGIN PUBLIC KEY-----')) {
    runtimePublicKeyPem = normalized;
  }
}

function validateApiBaseUrl(rawUrl) {
  const clean = String(rawUrl || process.env.ZENTERPRIME_API_URL || '').trim().replace(/\/+$/, '');
  if (!clean) return null;
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const isLocalDev = parsed.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1');
  if (parsed.protocol === 'https:' || isLocalDev) {
    return `${parsed.protocol}//${parsed.host}`;
  }
  return null;
}

function validateSupabaseConfig(supabaseUrl, supabaseAnonKey) {
  const cleanUrl = String(supabaseUrl || '').trim().replace(/\/+$/, '');
  const cleanKey = String(supabaseAnonKey || '').trim();
  if (!cleanUrl || !cleanKey) {
    throw new Error('Missing Supabase configuration.');
  }
  let parsed;
  try {
    parsed = new URL(cleanUrl);
  } catch {
    throw new Error('Invalid Supabase URL.');
  }
  const host = parsed.hostname.toLowerCase();
  const isAllowedHost =
    parsed.protocol === 'https:' && (host === 'supabase.co' || host.endsWith('.supabase.co'));
  if (!isAllowedHost) {
    throw new Error('Untrusted Supabase host rejected.');
  }
  return { url: `${parsed.protocol}//${parsed.host}`, anonKey: cleanKey };
}

function getCacheFilePath(app, filename = CACHE_FILENAME) {
  const userDataDir = path.resolve(app.getPath('userData'));
  const targetPath = path.resolve(userDataDir, filename);
  if (!targetPath.startsWith(userDataDir + path.sep)) {
    throw new Error('Invalid cache path');
  }
  return targetPath;
}

/**
 * Cryptographically verifies a server-signed ECDSA P-256 (ES256 / IEEE P1363) entitlement token
 * using ONLY the trusted public verification key (private key NEVER exists in Electron).
 */
function verifySignedEntitlementToken(token, expectedUserId, options = {}) {
  if (typeof token !== 'string' || !token.startsWith('v2.')) {
    return { valid: false, reason: 'invalid_signature' };
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v2' || !parts[1] || !parts[2]) {
    return { valid: false, reason: 'invalid_signature' };
  }

  const publicKeyPem = options.publicKeyPem ? normalizePem(options.publicKeyPem) : getPinnedPublicKeyPem();
  if (!publicKeyPem || !publicKeyPem.includes('-----BEGIN PUBLIC KEY-----')) {
    return { valid: false, reason: 'missing_public_key' };
  }

  let claims;
  try {
    const publicKey = crypto.createPublicKey(publicKeyPem);
    const sigBuf = Buffer.from(parts[2], 'base64url');
    if (sigBuf.length !== 64) {
      return { valid: false, reason: 'invalid_signature' };
    }
    const ok = crypto.verify(
      'sha256',
      Buffer.from(`v2.${parts[1]}`, 'utf8'),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      sigBuf
    );
    if (!ok) {
      return { valid: false, reason: 'invalid_signature' };
    }
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!claims || claims.v !== 2 || claims.alg !== 'ES256' || !claims.userId) {
      return { valid: false, reason: 'invalid_signature' };
    }
  } catch {
    return { valid: false, reason: 'invalid_signature' };
  }

  if (!expectedUserId || claims.userId !== expectedUserId) {
    return { valid: false, reason: 'user_mismatch', claims };
  }

  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const issuedAtMs = Date.parse(claims.issuedAt || claims.serverTime || '');
  if (Number.isNaN(issuedAtMs)) {
    return { valid: false, reason: 'invalid_signature', claims };
  }

  // Clock rollback protection
  if (nowMs < issuedAtMs - CLOCK_SKEW_TOLERANCE_MS) {
    return { valid: false, reason: 'clock_tampered', claims };
  }
  const watermarkMs = Math.max(lastObservedClockMs, options.lastObservedMs || 0);
  if (watermarkMs > 0 && nowMs < watermarkMs - CLOCK_SKEW_TOLERANCE_MS) {
    return { valid: false, reason: 'clock_tampered', claims };
  }
  lastObservedClockMs = Math.max(lastObservedClockMs, issuedAtMs, nowMs);

  if (options.allowInactive) {
    return { valid: true, claims };
  }

  if (!claims.isDeveloper) {
    if (isActivePaidLifecycleState(claims.lifecycleState)) {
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
      const trialEndMs = trialEndIso ? Date.parse(trialEndIso) : NaN;
      if (Number.isNaN(trialEndMs) || nowMs >= trialEndMs) {
        return { valid: false, reason: 'license_expired', claims };
      }
    }
  }

  if (options.enforceOfflineGrace !== false) {
    const graceIso = claims.offlineGraceUntil || null;
    const graceMs = graceIso ? Date.parse(graceIso) : NaN;
    if (!graceIso || Number.isNaN(graceMs) || nowMs >= graceMs) {
      return { valid: false, reason: 'offline_grace_expired', claims };
    }
  }

  return { valid: true, claims };
}

function buildSnapshotFromVerifiedClaims(claims, entitlementToken) {
  const isDev = Boolean(claims.isDeveloper);
  const lifecycleState = isDev ? 'active_lifetime' : claims.lifecycleState;
  const plan = isDev ? 'professional' : normalizePlanId(claims.plan);
  const entitlements = computeEntitlements(lifecycleState, plan);
  return {
    serverTime: claims.serverTime || claims.issuedAt,
    userId: claims.userId,
    email: String(claims.email || '').toLowerCase(),
    licenseId: claims.licenseId || null,
    licenseKeyMasked: claims.licenseKeyMasked || null,
    lifecycleState,
    plan,
    billingCycle: isDev ? 'lifetime' : claims.billingCycle,
    priceInr: claims.priceInr ?? null,
    startsAt: claims.startsAt || null,
    expiresAt: isDev ? null : (claims.expiresAt || null),
    trialStart: isDev ? null : (claims.trialStart || null),
    trialEnd: isDev ? null : (claims.trialEnd || null),
    trialActive: isDev ? false : Boolean(claims.trialActive),
    isDeveloper: isDev,
    workspaceCount: typeof claims.workspaceCount === 'number' ? claims.workspaceCount : 0,
    entitlements,
    beacon: {
      status: isDev ? 'authorized' : (claims.beaconStatus || 'not_applicable'),
      maxDevices: isDev ? Math.max(5, claims.maxDevices || 5) : (claims.maxDevices || entitlements.maxDevices),
      activeDevices: [],
    },
    paymentVerified: Boolean(claims.paymentVerified),
    approved: Boolean(claims.approved),
    signedAt: claims.issuedAt,
    offlineGraceUntil: claims.offlineGraceUntil || null,
    entitlementToken,
  };
}

function normalizePlanId(rawPlan) {
  const val = String(rawPlan || '').trim().toLowerCase();
  if (val === 'professional' || val === 'advanced' || val === 'pro' || val === 'trial_professional') return 'professional';
  if (val === 'standard' || val === 'basic' || val === 'silver' || val === 'trial_standard') return 'standard';
  if (val === 'trial' || val === 'evaluation') return 'trial';
  return 'none';
}

function isActivePaidLifecycleState(state) {
  return state === 'active_monthly' || state === 'active_yearly' || state === 'active_lifetime';
}

function computeEntitlements(lifecycleState, plan) {
  const isPaidActive = isActivePaidLifecycleState(lifecycleState);
  const isTrialActive = lifecycleState === 'trial';
  const isPro = (isPaidActive || isTrialActive) && plan === 'professional';
  const isStd = (isPaidActive || isTrialActive) && plan !== 'professional';

  if (isPro) {
    return {
      maxDevices: 5,
      multiPcAccess: true,
      dualSync: true,
      hsnSummary: true,
      gstrReports: true,
      purchaseOrders: true,
      stockGroups: true,
      godowns: true,
      workspaceExport: true,
      gstPartnerConnect: true,
      gstPartnerInvoicing: true,
      canWrite: true,
      maxWorkspaces: null,
    };
  }

  if (isStd) {
    return {
      maxDevices: 1,
      multiPcAccess: false,
      dualSync: false,
      hsnSummary: false,
      gstrReports: false,
      purchaseOrders: false,
      stockGroups: false,
      godowns: false,
      workspaceExport: true,
      gstPartnerConnect: false,
      gstPartnerInvoicing: false,
      canWrite: true,
      maxWorkspaces: null,
    };
  }

  return {
    maxDevices: 1,
    multiPcAccess: false,
    dualSync: false,
    hsnSummary: false,
    gstrReports: false,
    purchaseOrders: false,
    stockGroups: false,
    godowns: false,
    workspaceExport: true,
    gstPartnerConnect: false,
    gstPartnerInvoicing: false,
    canWrite: false,
    maxWorkspaces: 1,
  };
}

function computeOfflineGraceUntil(snapshot, nowMs = Date.now()) {
  if (!snapshot) return null;
  if (snapshot.isDeveloper) {
    return new Date(nowMs + OFFLINE_GRACE_WINDOW_MS).toISOString();
  }
  if (!isActivePaidLifecycleState(snapshot.lifecycleState) && snapshot.lifecycleState !== 'trial') {
    return null;
  }
  const graceCapMs = nowMs + OFFLINE_GRACE_WINDOW_MS;
  if (snapshot.billingCycle === 'lifetime') {
    return new Date(graceCapMs).toISOString();
  }
  if (snapshot.expiresAt) {
    const expiryMs = Date.parse(snapshot.expiresAt);
    if (!Number.isNaN(expiryMs)) {
      if (expiryMs <= nowMs) return null;
      return new Date(Math.min(graceCapMs, expiryMs)).toISOString();
    }
  }
  return new Date(graceCapMs).toISOString();
}

function maskLicenseKey(rawKey) {
  if (!rawKey) return null;
  const clean = String(rawKey).trim();
  if (clean.length < 6) return '****';
  return `${clean.slice(0, 4)}-****-${clean.slice(-4)}`;
}

function isDeveloperFlagEnabled(value) {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return (
      normalized === 'true' ||
      normalized === 'yes' ||
      normalized === 'y' ||
      normalized === 't' ||
      normalized === '1'
    );
  }
  return false;
}

function isDeveloperRecord(profile, licRow) {
  if (profile && isDeveloperFlagEnabled(profile.is_developer)) return true;
  if (profile && String(profile.license_type || '').trim().toLowerCase() === 'developer') return true;
  if (licRow && isDeveloperFlagEnabled(licRow.is_developer)) return true;
  if (
    licRow &&
    licRow.metadata &&
    typeof licRow.metadata === 'object' &&
    isDeveloperFlagEnabled(licRow.metadata.is_developer)
  ) {
    return true;
  }
  return false;
}

function applyDeveloperExemption(snapshot) {
  if (!snapshot || !isDeveloperFlagEnabled(snapshot.isDeveloper)) return snapshot;
  const devEntitlements = computeEntitlements('active_lifetime', 'professional');
  return {
    ...snapshot,
    isDeveloper: true,
    lifecycleState: 'active_lifetime',
    plan: 'professional',
    billingCycle: 'lifetime',
    expiresAt: null,
    trialStart: null,
    trialEnd: null,
    trialActive: false,
    entitlements: devEntitlements,
    beacon: {
      status: 'authorized',
      maxDevices: Math.max(5, (snapshot.beacon && snapshot.beacon.maxDevices) || 5),
      activeDevices: Array.isArray(snapshot.beacon && snapshot.beacon.activeDevices)
        ? snapshot.beacon.activeDevices
        : [],
    },
  };
}

const VERIFIED_PAYMENT_STATUSES = new Set([
  'paid', 'captured', 'verified', 'succeeded', 'completed', 'settled', 'authorized_and_captured', 'success',
]);
const REJECTED_PAYMENT_STATUSES = new Set([
  'unpaid', 'pending', 'failed', 'refunded', 'created', 'attempted', 'cancelled', 'canceled', 'disputed', 'chargeback', 'expired', 'none',
]);
const APPROVED_STATUSES = new Set(['approved', 'active', 'verified', 'auto_approved']);
const REJECTED_APPROVAL_STATUSES = new Set([
  'pending', 'pending_approval', 'rejected', 'denied', 'suspended', 'revoked', 'unapproved', 'hold', 'blocked',
]);

function isLicenseRowPaidAndApproved(row) {
  if (!row || typeof row !== 'object') return { paymentVerified: false, approved: false };
  const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  const rawPayment = String(
    row.payment_status ?? row.razorpay_payment_status ?? meta.payment_status ?? meta.razorpay_payment_status ?? ''
  ).trim().toLowerCase();
  let paymentVerified = true;
  if (row.is_paid === false || row.payment_verified === false || meta.is_paid === false || meta.payment_verified === false) {
    paymentVerified = false;
  } else if (rawPayment && (REJECTED_PAYMENT_STATUSES.has(rawPayment) || !VERIFIED_PAYMENT_STATUSES.has(rawPayment))) {
    paymentVerified = false;
  }

  const rawApproval = String(row.approval_status ?? meta.approval_status ?? '').trim().toLowerCase();
  let approved = true;
  if (row.is_approved === false || row.approved === false || meta.is_approved === false || meta.approved === false) {
    approved = false;
  } else if (rawApproval && (REJECTED_APPROVAL_STATUSES.has(rawApproval) || !APPROVED_STATUSES.has(rawApproval))) {
    approved = false;
  }
  return { paymentVerified, approved };
}

function pickPrimaryLicenseRow(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const nowMs = Date.now();
  const scoreRow = (row) => {
    const rawStatus = String(row.status || row.license_status || '').trim().toLowerCase();
    const rawCycle = String(row.billing_cycle || row.billing_period || '').trim().toLowerCase();
    const expMs = row.expires_at ? Date.parse(row.expires_at) : NaN;
    const isUnexpired = rawCycle === 'lifetime' || !row.expires_at || Number.isNaN(expMs) || expMs > nowMs;
    const { paymentVerified, approved } = isLicenseRowPaidAndApproved(row);
    if (isDeveloperRecord(null, row)) return 100;
    if ((rawStatus === 'active' || (rawStatus === '' && row.is_active === true)) && isUnexpired && paymentVerified && approved) return 80;
    if (rawStatus === 'pending_activation' || rawStatus === 'pending') return 50;
    if (rawStatus === 'expired' || !isUnexpired) return 30;
    if (rawStatus === 'cancelled' || rawStatus === 'revoked' || rawStatus === 'suspended') return 10;
    return 0;
  };
  return [...rows].sort((a, b) => scoreRow(b) - scoreRow(a))[0] || null;
}

function evaluateDirectAccountState({ auth, profile, licenseRows, workspaceCount, nowMs = Date.now() }) {
  const nowIso = new Date(nowMs).toISOString();
  const licRow = pickPrimaryLicenseRow(licenseRows || []);
  const isDeveloper = isDeveloperRecord(profile, licRow);

  // If profiles.is_developer is YES/true, do not implement the trial system on this account
  if (isDeveloper) {
    const baseDev = {
      serverTime: nowIso,
      userId: auth.userId,
      email: String(auth.email || '').toLowerCase(),
      licenseId: licRow && licRow.id ? String(licRow.id) : null,
      licenseKeyMasked: licRow ? maskLicenseKey(licRow.license_key) : null,
      lifecycleState: 'active_lifetime',
      plan: 'professional',
      billingCycle: 'lifetime',
      priceInr: null,
      startsAt: (licRow && (licRow.starts_at || licRow.created_at)) || (profile && profile.created_at) || auth.createdAt || nowIso,
      expiresAt: null,
      trialStart: null,
      trialEnd: null,
      trialActive: false,
      isDeveloper: true,
      workspaceCount: Number(workspaceCount || 0),
      entitlements: computeEntitlements('active_lifetime', 'professional'),
      beacon: { status: 'authorized', maxDevices: 5, activeDevices: [] },
      paymentVerified: true,
      approved: true,
    };
    const devSnap = applyDeveloperExemption(baseDev);
    devSnap.offlineGraceUntil = computeOfflineGraceUntil(devSnap, nowMs);
    return devSnap;
  }

  const trialStart = (profile && (profile.trial_start || profile.created_at)) || auth.createdAt || nowIso;
  const trialStartMs = Date.parse(trialStart);
  const computedTrialEnd = !Number.isNaN(trialStartMs)
    ? new Date(trialStartMs + 14 * 24 * 60 * 60 * 1000).toISOString()
    : new Date(nowMs + 14 * 24 * 60 * 60 * 1000).toISOString();
  const trialEnd = (profile && profile.trial_end) || computedTrialEnd;
  const trialEndMs = Date.parse(trialEnd);
  const trialActive = !Number.isNaN(trialEndMs) && trialEndMs > nowMs;

  let lifecycleState = trialActive ? 'trial' : 'no_paid_license';
  let plan = trialActive ? 'trial' : 'none';
  let billingCycle = trialActive ? 'trial' : null;
  let expiresAt = trialEnd;
  let startsAt = trialStart;
  let paymentVerified = false;
  let approved = trialActive;

  if (licRow) {
    const rawStatus = String(licRow.status || licRow.license_status || '').trim().toLowerCase();
    const rawCycle = String(licRow.billing_cycle || licRow.billing_period || 'monthly').trim().toLowerCase();
    const normalizedPlan = normalizePlanId(licRow.plan || licRow.license_type);
    const paidPlan = normalizedPlan === 'professional' ? 'professional' : 'standard';
    const licExpMs = licRow.expires_at ? Date.parse(licRow.expires_at) : NaN;
    const isExpiredByTime = rawCycle !== 'lifetime' && !Number.isNaN(licExpMs) && licExpMs <= nowMs;
    const payCheck = isLicenseRowPaidAndApproved(licRow);
    paymentVerified = payCheck.paymentVerified;
    approved = payCheck.approved;

    if (rawStatus === 'revoked' || rawStatus === 'suspended') {
      lifecycleState = 'revoked';
      plan = paidPlan;
      billingCycle = rawCycle === 'yearly' || rawCycle === 'lifetime' ? rawCycle : 'monthly';
      startsAt = licRow.starts_at || licRow.created_at || startsAt;
      expiresAt = licRow.expires_at || null;
    } else if (rawStatus === 'cancelled' || rawStatus === 'canceled') {
      lifecycleState = 'cancelled';
      plan = paidPlan;
      billingCycle = rawCycle === 'yearly' || rawCycle === 'lifetime' ? rawCycle : 'monthly';
      startsAt = licRow.starts_at || licRow.created_at || startsAt;
      expiresAt = licRow.expires_at || null;
    } else if (!paymentVerified || !approved || rawStatus === 'pending_activation' || rawStatus === 'pending') {
      if (trialActive) {
        lifecycleState = 'trial';
        plan = 'trial';
        billingCycle = 'trial';
        startsAt = trialStart;
        expiresAt = trialEnd;
        approved = true;
      } else {
        lifecycleState = 'pending_activation';
        plan = paidPlan;
        billingCycle = rawCycle === 'yearly' || rawCycle === 'lifetime' ? rawCycle : 'monthly';
        startsAt = licRow.starts_at || licRow.created_at || startsAt;
        expiresAt = licRow.expires_at || null;
      }
    } else if (rawStatus === 'expired' || isExpiredByTime) {
      lifecycleState = 'expired';
      plan = paidPlan;
      billingCycle = rawCycle === 'yearly' || rawCycle === 'lifetime' ? rawCycle : 'monthly';
      startsAt = licRow.starts_at || licRow.created_at || startsAt;
      expiresAt = licRow.expires_at || null;
    } else if ((rawStatus === 'active' || (rawStatus === '' && licRow.is_active === true)) && paymentVerified && approved) {
      plan = paidPlan;
      if (rawCycle === 'lifetime') {
        lifecycleState = 'active_lifetime';
        billingCycle = 'lifetime';
        expiresAt = null;
      } else if (rawCycle === 'yearly' || rawCycle === 'annual') {
        lifecycleState = 'active_yearly';
        billingCycle = 'yearly';
        expiresAt = licRow.expires_at || null;
      } else {
        lifecycleState = 'active_monthly';
        billingCycle = 'monthly';
        expiresAt = licRow.expires_at || null;
      }
      startsAt = licRow.starts_at || licRow.created_at || startsAt;
    }
  }

  const entitlements = computeEntitlements(lifecycleState, plan);
  const snapshot = {
    serverTime: nowIso,
    userId: auth.userId,
    email: String(auth.email || '').toLowerCase(),
    licenseId: licRow && licRow.id ? String(licRow.id) : null,
    licenseKeyMasked: licRow ? maskLicenseKey(licRow.license_key) : null,
    lifecycleState,
    plan,
    billingCycle,
    priceInr: typeof (licRow && licRow.price_inr) === 'number' ? licRow.price_inr : null,
    startsAt,
    expiresAt,
    trialStart,
    trialEnd,
    trialActive: lifecycleState === 'trial',
    isDeveloper: false,
    workspaceCount: Number(workspaceCount || 0),
    entitlements,
    beacon: {
      status: isActivePaidLifecycleState(lifecycleState) ? 'authorized' : 'not_applicable',
      maxDevices: entitlements.maxDevices,
      activeDevices: [],
    },
    paymentVerified,
    approved,
  };
  snapshot.offlineGraceUntil = computeOfflineGraceUntil(snapshot, nowMs);
  return snapshot;
}

function coerceRpcSnapshot(rpcData, auth) {
  if (!rpcData || typeof rpcData !== 'object') return null;
  const userId = String(rpcData.userId || auth.userId || '');
  if (!userId) return null;
  const isDeveloper = Boolean(rpcData.isDeveloper);
  const plan = normalizePlanId(rpcData.plan);
  const lifecycleState = rpcData.lifecycleState || 'no_paid_license';
  const entitlements = computeEntitlements(lifecycleState, plan);
  const isPaid = isActivePaidLifecycleState(lifecycleState);
  const paymentVerified =
    isDeveloper ||
    (rpcData.paymentVerified !== undefined
      ? Boolean(rpcData.paymentVerified)
      : isPaid);
  const approved =
    isDeveloper ||
    (rpcData.approved !== undefined
      ? Boolean(rpcData.approved)
      : isPaid || lifecycleState === 'trial');
  const base = {
    serverTime: rpcData.serverTime || new Date().toISOString(),
    userId,
    email: String(rpcData.email || auth.email || '').toLowerCase(),
    licenseId: rpcData.licenseId ? String(rpcData.licenseId) : null,
    licenseKeyMasked: rpcData.licenseKeyMasked ? String(rpcData.licenseKeyMasked) : null,
    lifecycleState,
    plan,
    billingCycle: rpcData.billingCycle || null,
    priceInr: typeof rpcData.priceInr === 'number' ? rpcData.priceInr : null,
    startsAt: rpcData.startsAt || null,
    expiresAt: rpcData.expiresAt || null,
    trialStart: rpcData.trialStart || null,
    trialEnd: rpcData.trialEnd || null,
    trialActive: Boolean(rpcData.trialActive),
    isDeveloper,
    paymentVerified,
    approved,
    workspaceCount: typeof rpcData.workspaceCount === 'number' ? rpcData.workspaceCount : 0,
    entitlements,
    beacon: {
      status: (rpcData.beacon && rpcData.beacon.status) || 'not_applicable',
      maxDevices:
        rpcData.beacon && typeof rpcData.beacon.maxDevices === 'number'
          ? rpcData.beacon.maxDevices
          : entitlements.maxDevices,
      activeDevices: Array.isArray(rpcData.beacon && rpcData.beacon.activeDevices)
        ? rpcData.beacon.activeDevices
        : [],
    },
  };
  const finalSnap = applyDeveloperExemption(base);
  const serverNowMs = Date.parse(finalSnap.serverTime);
  finalSnap.offlineGraceUntil = computeOfflineGraceUntil(
    finalSnap,
    Number.isNaN(serverNowMs) ? Date.now() : serverNowMs
  );
  return finalSnap;
}

function getFetcher(net) {
  if (net && typeof net.fetch === 'function') return net.fetch.bind(net);
  if (typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis);
  throw new Error('No fetch implementation available.');
}

async function supabaseJsonFetch(fetcher, fullUrl, headers, method = 'GET', bodyObj = undefined) {
  const opts = {
    method,
    headers,
  };
  if (bodyObj !== undefined) {
    opts.body = JSON.stringify(bodyObj);
  }
  const resp = await fetcher(fullUrl, opts);
  const text = await resp.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text || null;
  }
  return { ok: resp.ok, status: resp.status, data };
}

async function verifyAuthUser(fetcher, config, token) {
  try {
    const res = await supabaseJsonFetch(fetcher, `${config.url}/auth/v1/user`, {
      apikey: config.anonKey,
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    });
    if (res.ok && res.data && isValidUuid(res.data.id)) {
      return {
        ok: true,
        auth: {
          userId: String(res.data.id),
          email: String(res.data.email || '').trim().toLowerCase(),
          createdAt: res.data.created_at || null,
        },
      };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, unauthorized: true, status: res.status };
    }
    return { ok: false, isNetworkFailure: res.status === 0 || res.status >= 500, status: res.status };
  } catch {
    return { ok: false, isNetworkFailure: true, status: 0 };
  }
}

/**
 * Persists ONLY a server-signed ECDSA entitlement token to disk.
 * Never self-signs local data with a hostname-derived secret.
 */
function saveOfflineEnvelope(app, userId, snapshot) {
  try {
    if (!snapshot || !snapshot.entitlementToken || !String(snapshot.entitlementToken).startsWith('v2.')) {
      return;
    }
    const filePath = getCacheFilePath(app);
    const envelope = {
      v: 2,
      userId,
      cachedAt: new Date().toISOString(),
      entitlementToken: String(snapshot.entitlementToken),
    };
    fs.writeFileSync(filePath, JSON.stringify(envelope), { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Non-fatal local cache write error
  }
}

function saveSealedSupabaseEnvelope(app, userId, snapshot) {
  try {
    const safeStorage = getElectronSafeStorage();
    if (!safeStorage || !snapshot || !userId) return;
    const filePath = getCacheFilePath(app, SEALED_CACHE_FILENAME);
    const payload = {
      v: 2,
      source: 'supabase_direct',
      userId,
      cachedAt: new Date().toISOString(),
      snapshot: {
        ...snapshot,
        entitlementToken: undefined,
      },
    };
    const encrypted = safeStorage.encryptString(JSON.stringify(payload));
    fs.writeFileSync(filePath, encrypted, { mode: 0o600 });
  } catch {
    // Non-fatal local cache write error
  }
}

function readSealedSupabaseEnvelope(app, expectedUserId, nowMs = Date.now(), options = {}) {
  try {
    const safeStorage = getElectronSafeStorage();
    if (!safeStorage) return { valid: false, reason: 'no_cache' };
    const filePath = getCacheFilePath(app, SEALED_CACHE_FILENAME);
    if (!fs.existsSync(filePath)) return { valid: false, reason: 'no_cache' };

    const encryptedBuf = fs.readFileSync(filePath);
    const decrypted = safeStorage.decryptString(encryptedBuf);
    const parsed = JSON.parse(decrypted);
    if (!parsed || parsed.v !== 2 || !parsed.snapshot || typeof parsed.snapshot !== 'object') {
      return { valid: false, reason: 'invalid_signature' };
    }
    if (!expectedUserId || parsed.userId !== expectedUserId || parsed.snapshot.userId !== expectedUserId) {
      return { valid: false, reason: 'user_mismatch' };
    }

    const snap = parsed.snapshot;
    const issuedAtMs = Date.parse(snap.serverTime || parsed.cachedAt || '');
    if (Number.isNaN(issuedAtMs)) {
      return { valid: false, reason: 'invalid_signature' };
    }

    // Clock rollback protection
    if (nowMs < issuedAtMs - CLOCK_SKEW_TOLERANCE_MS) {
      return { valid: false, reason: 'clock_tampered' };
    }
    const watermarkMs = Math.max(lastObservedClockMs, options.lastObservedMs || 0);
    if (watermarkMs > 0 && nowMs < watermarkMs - CLOCK_SKEW_TOLERANCE_MS) {
      return { valid: false, reason: 'clock_tampered' };
    }
    lastObservedClockMs = Math.max(lastObservedClockMs, issuedAtMs, nowMs);

    if (!snap.isDeveloper) {
      if (isActivePaidLifecycleState(snap.lifecycleState)) {
        if (snap.paymentVerified !== true) {
          return { valid: false, reason: 'payment_unverified' };
        }
        if (snap.approved !== true) {
          return { valid: false, reason: 'approval_unverified' };
        }
      } else if (snap.lifecycleState !== 'trial') {
        return { valid: false, reason: 'inactive_license' };
      }

      if (snap.billingCycle !== 'lifetime' && snap.expiresAt) {
        const expMs = Date.parse(snap.expiresAt);
        if (Number.isNaN(expMs) || nowMs >= expMs) {
          const expiredSnap = signElectronVerifiedSnapshot({
            ...snap,
            lifecycleState: 'expired',
            entitlements: computeEntitlements('expired', snap.plan),
          });
          return { valid: false, reason: 'license_expired', snapshot: expiredSnap };
        }
      }

      if (snap.lifecycleState === 'trial') {
        const trialEndIso = snap.trialEnd || snap.expiresAt;
        const trialEndMs = trialEndIso ? Date.parse(trialEndIso) : NaN;
        if (Number.isNaN(trialEndMs) || nowMs >= trialEndMs) {
          const expiredSnap = signElectronVerifiedSnapshot({
            ...snap,
            lifecycleState: 'expired',
            entitlements: computeEntitlements('expired', snap.plan),
          });
          return { valid: false, reason: 'license_expired', snapshot: expiredSnap };
        }
      }
    }

    const graceIso = snap.offlineGraceUntil || null;
    const graceMs = graceIso ? Date.parse(graceIso) : NaN;
    if (!graceIso || Number.isNaN(graceMs) || nowMs >= graceMs) {
      return { valid: false, reason: 'offline_grace_expired', offlineGraceUntil: graceIso };
    }

    const reSigned = signElectronVerifiedSnapshot(snap);
    return { valid: true, snapshot: reSigned, offlineGraceUntil: graceIso };
  } catch {
    return { valid: false, reason: 'no_cache' };
  }
}

function clearOfflineEnvelope(app) {
  for (const filename of [CACHE_FILENAME, SEALED_CACHE_FILENAME]) {
    try {
      const filePath = getCacheFilePath(app, filename);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // Non-fatal
    }
  }
}

function readOfflineEnvelope(app, expectedUserId, nowMs = Date.now(), options = {}) {
  try {
    const filePath = getCacheFilePath(app, CACHE_FILENAME);
    if (!fs.existsSync(filePath)) {
      return readSealedSupabaseEnvelope(app, expectedUserId, nowMs, options);
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.entitlementToken !== 'string') {
      return { valid: false, reason: 'invalid_signature' };
    }
    if (!expectedUserId || parsed.userId !== expectedUserId) {
      return { valid: false, reason: 'user_mismatch' };
    }

    const verification = verifySignedEntitlementToken(parsed.entitlementToken, expectedUserId, {
      publicKeyPem: options.publicKeyPem,
      nowMs,
      lastObservedMs: options.lastObservedMs,
      allowInactive: false,
      enforceOfflineGrace: true,
    });

    if (!verification.valid || !verification.claims) {
      const claimSnap = verification.claims
        ? buildSnapshotFromVerifiedClaims(verification.claims, parsed.entitlementToken)
        : undefined;
      return {
        valid: false,
        reason: verification.reason || 'invalid_signature',
        snapshot:
          verification.reason === 'license_expired' && claimSnap
            ? { ...claimSnap, lifecycleState: 'expired', entitlements: computeEntitlements('expired', claimSnap.plan) }
            : claimSnap,
        offlineGraceUntil: verification.claims ? verification.claims.offlineGraceUntil : null,
      };
    }

    const snap = buildSnapshotFromVerifiedClaims(verification.claims, parsed.entitlementToken);
    return { valid: true, snapshot: snap, offlineGraceUntil: verification.claims.offlineGraceUntil || null };
  } catch {
    return readSealedSupabaseEnvelope(app, expectedUserId, nowMs, options);
  }
}

async function fetchDirectSupabaseSnapshot(fetcher, config, token, auth) {
  const headers = {
    apikey: config.anonKey,
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  };

  let profile = null;
  try {
    const profRes = await supabaseJsonFetch(
      fetcher,
      `${config.url}/rest/v1/profiles?select=*&id=eq.${encodeURIComponent(auth.userId)}&limit=1`,
      headers
    );
    if (profRes.ok && Array.isArray(profRes.data) && profRes.data[0]) {
      profile = profRes.data[0];
    }
  } catch {}
  if (!profile) {
    try {
      const profByUserId = await supabaseJsonFetch(
        fetcher,
        `${config.url}/rest/v1/profiles?select=*&user_id=eq.${encodeURIComponent(auth.userId)}&limit=1`,
        headers
      );
      if (profByUserId.ok && Array.isArray(profByUserId.data) && profByUserId.data[0]) {
        profile = profByUserId.data[0];
      }
    } catch {}
  }

  let licenseRows = [];
  try {
    const licRes = await supabaseJsonFetch(
      fetcher,
      `${config.url}/rest/v1/licenses?select=*&user_id=eq.${encodeURIComponent(auth.userId)}&limit=20`,
      headers
    );
    if (licRes.ok && Array.isArray(licRes.data)) {
      licenseRows = licRes.data;
    }
  } catch {}

  let workspaceCount = 0;
  try {
    const compRes = await supabaseJsonFetch(
      fetcher,
      `${config.url}/rest/v1/companies?select=id&is_deleted=eq.false&or=(created_by.eq.${encodeURIComponent(auth.userId)},user_id.eq.${encodeURIComponent(auth.userId)})`,
      headers
    );
    if (compRes.ok && Array.isArray(compRes.data)) {
      workspaceCount = compRes.data.length;
    }
  } catch {}

  return evaluateDirectAccountState({ auth, profile, licenseRows, workspaceCount });
}

async function ensureBackendPublicKey(fetcher, apiBaseUrl) {
  const pinned = getPinnedPublicKeyPem();
  if (pinned) return pinned;
  if (!apiBaseUrl) return null;
  try {
    const res = await supabaseJsonFetch(fetcher, `${apiBaseUrl}/api/license/public-key`, {
      Accept: 'application/json',
    });
    if (res.ok && res.data && res.data.success && typeof res.data.publicKeyPem === 'string') {
      setRuntimePublicKeyPem(res.data.publicKeyPem);
      return getPinnedPublicKeyPem();
    }
  } catch {}
  return null;
}

async function callTrustedBackendLicenseApi(fetcher, apiBaseUrl, endpointPath, token, bodyObj) {
  if (!apiBaseUrl) return null;
  try {
    const res = await supabaseJsonFetch(
      fetcher,
      `${apiBaseUrl}${endpointPath}`,
      {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      'POST',
      bodyObj
    );
    return res;
  } catch {
    return { ok: false, status: 0, data: null, isNetworkFailure: true };
  }
}

async function callSupabaseLicenseRpc(fetcher, config, token, rpcName, rpcBody) {
  try {
    const res = await supabaseJsonFetch(
      fetcher,
      `${config.url}/rest/v1/rpc/${rpcName}`,
      {
        apikey: config.anonKey,
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      'POST',
      rpcBody
    );
    return res;
  } catch {
    return { ok: false, status: 0, data: null, isNetworkFailure: true };
  }
}

async function verifyLicenseDirectlyWithSupabase(fetcher, config, token, app, { deviceFingerprint, deviceName }) {
  const authRes = await verifyAuthUser(fetcher, config, token);
  if (!authRes.ok) {
    if (authRes.unauthorized) {
      return {
        success: false,
        code: 'UNAUTHENTICATED',
        error: 'Session expired or invalid. Please sign in again.',
        isNetworkFailure: false,
      };
    }
    return { success: false, isNetworkFailure: true };
  }

  const auth = authRes.auth;
  const cleanFp = deviceFingerprint ? String(deviceFingerprint).slice(0, 128) : null;
  const cleanName = deviceName ? String(deviceName).slice(0, 120) : 'Windows PC';

  // Prefer authoritative SECURITY DEFINER Supabase RPC `get_account_license_state`
  const rpcRes = await callSupabaseLicenseRpc(fetcher, config, token, 'get_account_license_state', {
    p_device_fingerprint: cleanFp,
    p_device_name: cleanName,
  });

  let verifiedSnap = null;
  if (rpcRes.ok && rpcRes.data && rpcRes.data.success === true) {
    verifiedSnap = coerceRpcSnapshot(rpcRes.data, auth);
  } else if (rpcRes.isNetworkFailure || rpcRes.status === 0 || rpcRes.status >= 500) {
    return { success: false, isNetworkFailure: true };
  } else {
    // RPC missing/unmigrated (e.g. 404/PGRST202): evaluate authenticated Supabase tables directly
    verifiedSnap = await fetchDirectSupabaseSnapshot(fetcher, config, token, auth);
  }

  if (!verifiedSnap) {
    return {
      success: false,
      code: 'LICENSE_VERIFICATION_FAILED',
      error: 'Unable to evaluate account license state from Supabase.',
      isNetworkFailure: false,
    };
  }

  // Also verify authoritative developer status via SECURITY DEFINER `get_my_launch_license_info`
  if (!verifiedSnap.isDeveloper) {
    try {
      const devRpc = await callSupabaseLicenseRpc(fetcher, config, token, 'get_my_launch_license_info', {});
      if (
        devRpc.ok &&
        devRpc.data &&
        typeof devRpc.data === 'object' &&
        !Array.isArray(devRpc.data) &&
        devRpc.data.code !== 'UNAUTHENTICATED' &&
        isDeveloperFlagEnabled(devRpc.data.isDeveloper)
      ) {
        verifiedSnap = applyDeveloperExemption({ ...verifiedSnap, isDeveloper: true });
        verifiedSnap.paymentVerified = true;
        verifiedSnap.approved = true;
        verifiedSnap.offlineGraceUntil = computeOfflineGraceUntil(verifiedSnap);
      }
    } catch {
      // Non-fatal; keep fail-closed non-developer status
    }
  }

  const signedSnap = signElectronVerifiedSnapshot(verifiedSnap);
  saveSealedSupabaseEnvelope(app, signedSnap.userId, signedSnap);
  return {
    success: true,
    snapshot: signedSnap,
    offlineFallback: false,
    electronDirectVerified: true,
  };
}

function registerLicenseHandlers(ipcMain, app, net) {
  const fetcher = getFetcher(net);

  ipcMain.handle('license:clear-cache', async () => {
    clearOfflineEnvelope(app);
    return { success: true };
  });

  ipcMain.handle('license:status', async (_event, payload = {}) => {
    const { token, supabaseUrl, supabaseAnonKey, apiBaseUrl, deviceFingerprint, deviceName, offlineHint } = payload || {};
    if (!token || typeof token !== 'string') {
      return { success: false, code: 'UNAUTHENTICATED', error: 'Authentication required.' };
    }

    const trustedApiBase = validateApiBaseUrl(apiBaseUrl);
    let config = null;
    try {
      config = validateSupabaseConfig(supabaseUrl, supabaseAnonKey);
    } catch (err) {
      if (!trustedApiBase) {
        return { success: false, code: 'INVALID_CONFIG', error: err.message };
      }
    }

    // 1. Online verification via trusted backend API when configured (returns server-signed ES256 token)
    if (!offlineHint && trustedApiBase) {
      const apiRes = await callTrustedBackendLicenseApi(fetcher, trustedApiBase, '/api/license/status', token, {
        deviceFingerprint: deviceFingerprint ? String(deviceFingerprint).slice(0, 128) : null,
        deviceName: deviceName ? String(deviceName).slice(0, 120) : null,
      });
      if (apiRes && apiRes.ok && apiRes.data && apiRes.data.success && apiRes.data.snapshot) {
        const snap = apiRes.data.snapshot;
        const pubKey = await ensureBackendPublicKey(fetcher, trustedApiBase);
        const check = verifySignedEntitlementToken(snap.entitlementToken, snap.userId, {
          publicKeyPem: pubKey,
          allowInactive: true,
          enforceOfflineGrace: false,
        });
        if (check.valid && check.claims) {
          const verifiedSnap = buildSnapshotFromVerifiedClaims(check.claims, snap.entitlementToken);
          verifiedSnap.beacon.activeDevices = Array.isArray(snap.beacon && snap.beacon.activeDevices)
            ? snap.beacon.activeDevices
            : [];
          saveOfflineEnvelope(app, verifiedSnap.userId, verifiedSnap);
          return { success: true, snapshot: verifiedSnap, offlineFallback: false };
        }
        return {
          success: false,
          code: 'INVALID_ENTITLEMENT_SIGNATURE',
          error: 'Server license response failed cryptographic signature verification.',
        };
      }
      if (apiRes && !apiRes.isNetworkFailure && apiRes.status >= 400 && apiRes.status < 500 && apiRes.status !== 404) {
        return {
          success: false,
          code: (apiRes.data && apiRes.data.code) || 'VERIFICATION_REJECTED',
          error: (apiRes.data && apiRes.data.error) || 'Account license verification failed.',
        };
      }
    }

    // 2. Online verification directly against trusted Supabase Auth + SECURITY DEFINER RPCs (standalone desktop EXE)
    if (!offlineHint && config) {
      const directRes = await verifyLicenseDirectlyWithSupabase(fetcher, config, token, app, {
        deviceFingerprint,
        deviceName,
      });
      if (directRes.success && directRes.snapshot) {
        return directRes;
      }
      if (!directRes.isNetworkFailure) {
        return directRes;
      }
    }

    // 3. Cryptographically verified / OS-DPAPI-sealed offline entitlement check (strictly user-scoped)
    let expectedUserId = null;
    try {
      const parts = token.split('.');
      if (parts.length === 3) {
        const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        if (isValidUuid(claims && claims.sub)) {
          expectedUserId = String(claims.sub);
        }
      }
    } catch {}

    const offlineValidation = readOfflineEnvelope(app, expectedUserId);
    if (offlineValidation.valid && offlineValidation.snapshot) {
      return {
        success: true,
        snapshot: offlineValidation.snapshot,
        offlineFallback: true,
        offlineValidation,
      };
    }

    return {
      success: false,
      code:
        offlineValidation.reason === 'offline_grace_expired'
          ? 'OFFLINE_GRACE_EXPIRED'
          : offlineValidation.reason === 'clock_tampered'
          ? 'CLOCK_TAMPERED'
          : 'OFFLINE_UNVERIFIED',
      error:
        offlineValidation.reason === 'offline_grace_expired'
          ? 'Your 7-day offline verification window has ended. Connect to the internet to revalidate your license.'
          : offlineValidation.reason === 'clock_tampered'
          ? 'System clock rollback detected. Restore accurate date & time and reconnect to verify your license.'
          : 'Internet connection to ZenterPrime licensing server is required to verify your account license.',
      offlineFallback: true,
      offlineValidation,
      isNetworkFailure: true,
    };
  });

  ipcMain.handle('license:activate', async (_event, payload = {}) => {
    const { token, supabaseUrl, supabaseAnonKey, apiBaseUrl, licenseKey, deviceFingerprint, deviceName, forceTransfer } = payload || {};
    if (!token || typeof token !== 'string') {
      return { success: false, code: 'UNAUTHENTICATED', error: 'Authentication required.' };
    }
    const cleanKey = String(licenseKey || '').trim().toUpperCase().replace(/\s+/g, '');
    if (!cleanKey || cleanKey.length < 6 || cleanKey.length > 64 || !/^[A-Z0-9-]+$/.test(cleanKey)) {
      return { success: false, code: 'INVALID_KEY_FORMAT', error: 'Invalid license activation key format.' };
    }

    const trustedApiBase = validateApiBaseUrl(apiBaseUrl);
    if (trustedApiBase) {
      const apiRes = await callTrustedBackendLicenseApi(fetcher, trustedApiBase, '/api/license/activate', token, {
        licenseKey: cleanKey,
        deviceFingerprint: deviceFingerprint ? String(deviceFingerprint).slice(0, 128) : null,
        deviceName: deviceName ? String(deviceName).slice(0, 120) : null,
        forceTransfer: Boolean(forceTransfer),
      });

      if (apiRes && apiRes.ok && apiRes.data && apiRes.data.success && apiRes.data.snapshot) {
        const snap = apiRes.data.snapshot;
        const pubKey = await ensureBackendPublicKey(fetcher, trustedApiBase);
        const check = verifySignedEntitlementToken(snap.entitlementToken, snap.userId, {
          publicKeyPem: pubKey,
          allowInactive: true,
          enforceOfflineGrace: false,
        });
        if (check.valid && check.claims) {
          const verifiedSnap = buildSnapshotFromVerifiedClaims(check.claims, snap.entitlementToken);
          saveOfflineEnvelope(app, verifiedSnap.userId, verifiedSnap);
          return { success: true, snapshot: verifiedSnap };
        }
        return {
          success: false,
          code: 'INVALID_ENTITLEMENT_SIGNATURE',
          error: 'Activation response failed cryptographic verification.',
        };
      }
      if (apiRes && !apiRes.isNetworkFailure && apiRes.status !== 404) {
        return {
          success: false,
          code: (apiRes.data && apiRes.data.code) || 'ACTIVATION_FAILED',
          error: (apiRes.data && apiRes.data.error) || 'License activation failed.',
          isNetworkFailure: false,
        };
      }
    }

    // Standalone desktop EXE fallback: activate via authenticated Supabase SECURITY DEFINER RPC
    let config = null;
    try {
      config = validateSupabaseConfig(supabaseUrl, supabaseAnonKey);
    } catch (err) {
      return { success: false, code: 'INVALID_CONFIG', error: err.message };
    }

    const authRes = await verifyAuthUser(fetcher, config, token);
    if (!authRes.ok) {
      return {
        success: false,
        code: authRes.unauthorized ? 'UNAUTHENTICATED' : 'NETWORK_ERROR',
        error: authRes.unauthorized
          ? 'Please sign in again before activating your license key.'
          : 'Unable to reach ZenterPrime licensing server. Check your internet connection.',
        isNetworkFailure: Boolean(authRes.isNetworkFailure),
      };
    }

    const rpcRes = await callSupabaseLicenseRpc(fetcher, config, token, 'activate_account_license', {
      p_license_key: cleanKey,
      p_device_fingerprint: deviceFingerprint ? String(deviceFingerprint).slice(0, 128) : null,
      p_device_name: deviceName ? String(deviceName).slice(0, 120) : 'Windows PC',
      p_force_transfer: Boolean(forceTransfer),
    });

    if (rpcRes.ok && rpcRes.data && rpcRes.data.success === true) {
      const coerced = coerceRpcSnapshot(rpcRes.data, authRes.auth);
      if (coerced) {
        const signedSnap = signElectronVerifiedSnapshot(coerced);
        saveSealedSupabaseEnvelope(app, signedSnap.userId, signedSnap);
        return { success: true, snapshot: signedSnap, electronDirectVerified: true };
      }
    }

    return {
      success: false,
      code: (rpcRes.data && rpcRes.data.code) || 'ACTIVATION_FAILED',
      error: (rpcRes.data && rpcRes.data.error) || 'License activation failed. Please check your key and try again.',
      isNetworkFailure: Boolean(rpcRes.isNetworkFailure),
    };
  });

  ipcMain.handle('license:heartbeat', async (_event, payload = {}) => {
    const { token, supabaseUrl, supabaseAnonKey, apiBaseUrl, deviceFingerprint, deviceName } = payload || {};
    if (!token || typeof token !== 'string') {
      return { success: false, code: 'UNAUTHENTICATED', error: 'Authentication required.' };
    }
    const trustedApiBase = validateApiBaseUrl(apiBaseUrl);
    if (trustedApiBase) {
      const apiRes = await callTrustedBackendLicenseApi(fetcher, trustedApiBase, '/api/license/beacon/heartbeat', token, {
        deviceFingerprint: deviceFingerprint ? String(deviceFingerprint).slice(0, 128) : null,
        deviceName: deviceName ? String(deviceName).slice(0, 120) : null,
      });
      if (apiRes && apiRes.ok && apiRes.data && apiRes.data.success && apiRes.data.snapshot) {
        const snap = apiRes.data.snapshot;
        const pubKey = await ensureBackendPublicKey(fetcher, trustedApiBase);
        const check = verifySignedEntitlementToken(snap.entitlementToken, snap.userId, {
          publicKeyPem: pubKey,
          allowInactive: true,
          enforceOfflineGrace: false,
        });
        if (check.valid && check.claims) {
          const verifiedSnap = buildSnapshotFromVerifiedClaims(check.claims, snap.entitlementToken);
          saveOfflineEnvelope(app, verifiedSnap.userId, verifiedSnap);
          return { success: true, snapshot: verifiedSnap };
        }
      }
    }

    let config = null;
    try {
      config = validateSupabaseConfig(supabaseUrl, supabaseAnonKey);
    } catch {
      return { success: false, code: 'BACKEND_URL_REQUIRED', error: 'Licensing server URL unavailable.' };
    }

    const authRes = await verifyAuthUser(fetcher, config, token);
    if (!authRes.ok) {
      return { success: false, isNetworkFailure: Boolean(authRes.isNetworkFailure) };
    }

    const rpcRes = await callSupabaseLicenseRpc(fetcher, config, token, 'license_beacon_heartbeat', {
      p_device_fingerprint: deviceFingerprint ? String(deviceFingerprint).slice(0, 128) : null,
      p_device_name: deviceName ? String(deviceName).slice(0, 120) : 'Windows PC',
    });

    if (rpcRes.ok && rpcRes.data && rpcRes.data.success === true) {
      const coerced = coerceRpcSnapshot(rpcRes.data, authRes.auth);
      if (coerced) {
        const signedSnap = signElectronVerifiedSnapshot(coerced);
        saveSealedSupabaseEnvelope(app, signedSnap.userId, signedSnap);
        return { success: true, snapshot: signedSnap, electronDirectVerified: true };
      }
    }

    return {
      success: false,
      code: (rpcRes.data && rpcRes.data.code) || 'NETWORK_ERROR',
      error: (rpcRes.data && rpcRes.data.error) || 'Heartbeat failed.',
      isNetworkFailure: Boolean(rpcRes.isNetworkFailure),
    };
  });

  ipcMain.handle('license:transfer', async (_event, payload = {}) => {
    const { token, supabaseUrl, supabaseAnonKey, apiBaseUrl, deviceFingerprint, deviceName, releaseDeviceId } = payload || {};
    if (!token || typeof token !== 'string') {
      return { success: false, code: 'UNAUTHENTICATED', error: 'Authentication required.' };
    }
    const trustedApiBase = validateApiBaseUrl(apiBaseUrl);
    if (trustedApiBase) {
      const apiRes = await callTrustedBackendLicenseApi(fetcher, trustedApiBase, '/api/license/beacon/transfer', token, {
        deviceFingerprint: deviceFingerprint ? String(deviceFingerprint).slice(0, 128) : null,
        deviceName: deviceName ? String(deviceName).slice(0, 120) : null,
        releaseDeviceId: isValidUuid(releaseDeviceId) ? releaseDeviceId : null,
      });
      if (apiRes && apiRes.ok && apiRes.data && apiRes.data.success && apiRes.data.snapshot) {
        const snap = apiRes.data.snapshot;
        const pubKey = await ensureBackendPublicKey(fetcher, trustedApiBase);
        const check = verifySignedEntitlementToken(snap.entitlementToken, snap.userId, {
          publicKeyPem: pubKey,
          allowInactive: true,
          enforceOfflineGrace: false,
        });
        if (check.valid && check.claims) {
          const verifiedSnap = buildSnapshotFromVerifiedClaims(check.claims, snap.entitlementToken);
          saveOfflineEnvelope(app, verifiedSnap.userId, verifiedSnap);
          return { success: true, snapshot: verifiedSnap };
        }
      }
    }

    let config = null;
    try {
      config = validateSupabaseConfig(supabaseUrl, supabaseAnonKey);
    } catch {
      return { success: false, code: 'BACKEND_URL_REQUIRED', error: 'Licensing server URL unavailable.' };
    }

    const authRes = await verifyAuthUser(fetcher, config, token);
    if (!authRes.ok) {
      return {
        success: false,
        code: authRes.unauthorized ? 'UNAUTHENTICATED' : 'NETWORK_ERROR',
        error: authRes.unauthorized ? 'Session expired. Please sign in again.' : 'Unable to reach licensing server.',
        isNetworkFailure: Boolean(authRes.isNetworkFailure),
      };
    }

    const rpcRes = await callSupabaseLicenseRpc(fetcher, config, token, 'transfer_license_beacon', {
      p_device_fingerprint: deviceFingerprint ? String(deviceFingerprint).slice(0, 128) : null,
      p_device_name: deviceName ? String(deviceName).slice(0, 120) : 'Windows PC',
      p_release_device_id: isValidUuid(releaseDeviceId) ? releaseDeviceId : null,
    });

    if (rpcRes.ok && rpcRes.data && rpcRes.data.success === true) {
      const coerced = coerceRpcSnapshot(rpcRes.data, authRes.auth);
      if (coerced) {
        const signedSnap = signElectronVerifiedSnapshot(coerced);
        saveSealedSupabaseEnvelope(app, signedSnap.userId, signedSnap);
        return { success: true, snapshot: signedSnap, electronDirectVerified: true };
      }
    }

    return {
      success: false,
      code: (rpcRes.data && rpcRes.data.code) || 'TRANSFER_FAILED',
      error: (rpcRes.data && rpcRes.data.error) || 'Could not transfer license seat to this PC.',
      isNetworkFailure: Boolean(rpcRes.isNetworkFailure),
    };
  });
}

module.exports = {
  registerLicenseHandlers,
  evaluateDirectAccountState,
  applyDeveloperExemption,
  pickPrimaryLicenseRow,
  computeEntitlements,
  computeOfflineGraceUntil,
  verifySignedEntitlementToken,
  buildSnapshotFromVerifiedClaims,
  setRuntimePublicKeyPem,
  saveOfflineEnvelope,
  readOfflineEnvelope,
  clearOfflineEnvelope,
};
