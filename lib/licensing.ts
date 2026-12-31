import { supabase, SUPABASE_URL, SUPABASE_ANON_KEY, isEffectivelyOffline } from './supabase';
import {
  ensureLicensePublicKeyLoaded,
  verifySignedEntitlementToken,
  type VerifiedEntitlementClaims
} from './licenseCrypto';

/* ========================================================================== */
/* Authoritative Plan Catalog, Lifecycle States & Entitlement Definitions     */
/* ========================================================================== */

export type LicensePlanId = 'none' | 'trial' | 'standard' | 'professional';
export type PaidPlanId = 'standard' | 'professional';
export type BillingCycle = 'monthly' | 'yearly' | 'lifetime' | 'trial' | null;

export type LicenseLifecycleState =
  | 'no_paid_license'
  | 'pending_activation'
  | 'active_monthly'
  | 'active_yearly'
  | 'active_lifetime'
  | 'expired'
  | 'cancelled'
  | 'revoked'
  | 'trial';

export type EntitlementKey =
  | 'multiPcAccess'
  | 'dualSync'
  | 'hsnSummary'
  | 'gstrReports'
  | 'purchaseOrders'
  | 'stockGroups'
  | 'godowns'
  | 'workspaceExport'
  | 'gstPartnerConnect'
  | 'gstPartnerInvoicing';

export interface LicenseEntitlements {
  maxDevices: number;
  multiPcAccess: boolean;
  dualSync: boolean;
  hsnSummary: boolean;
  gstrReports: boolean;
  purchaseOrders: boolean;
  stockGroups: boolean;
  godowns: boolean;
  workspaceExport: boolean;
  gstPartnerConnect: boolean;
  gstPartnerInvoicing: boolean;
  canWrite: boolean;
  maxWorkspaces: number | null;
}

export interface BeaconDevice {
  id: string;
  deviceFingerprint: string;
  deviceName: string;
  platform?: string;
  status: 'active' | 'transferred' | 'revoked';
  lastBeaconAt: string;
  activatedAt: string;
  isCurrentDevice: boolean;
}

export type LicenseBeaconStatus = 'authorized' | 'transfer_required' | 'revoked' | 'not_applicable';

export interface LicenseBeaconState {
  status: LicenseBeaconStatus;
  maxDevices: number;
  activeDevices: BeaconDevice[];
}

export interface AccountLicenseSnapshot {
  serverTime: string;
  userId: string;
  email: string;
  licenseId: string | null;
  licenseKeyMasked: string | null;
  lifecycleState: LicenseLifecycleState;
  plan: LicensePlanId;
  billingCycle: BillingCycle;
  priceInr: number | null;
  startsAt: string | null;
  expiresAt: string | null;
  trialStart: string | null;
  trialEnd: string | null;
  trialActive: boolean;
  isDeveloper: boolean;
  workspaceCount: number;
  entitlements: LicenseEntitlements;
  beacon: LicenseBeaconState;
  // Server-signed offline verification envelope (asymmetric ES256 entitlementToken)
  paymentVerified?: boolean;
  approved?: boolean;
  signedAt?: string;
  offlineGraceUntil?: string | null;
  signature?: string;
  entitlementToken?: string;
}

export interface OfflineLicenseValidationResult {
  valid: boolean;
  reason?:
    | 'no_cache'
    | 'user_mismatch'
    | 'missing_public_key'
    | 'invalid_signature'
    | 'clock_tampered'
    | 'payment_unverified'
    | 'approval_unverified'
    | 'inactive_license'
    | 'license_expired'
    | 'offline_grace_expired';
  snapshot?: AccountLicenseSnapshot;
  offlineGraceUntil?: string | null;
}

export interface PlanPricingTier {
  id: PaidPlanId;
  name: string;
  tagline: string;
  maxDevices: number;
  deviceLabel: string;
  pricing: {
    monthly: number;
    yearly: number;
    lifetime: number;
  };
  features: string[];
}

export const OFFLINE_GRACE_WINDOW_DAYS = 7;
export const OFFLINE_GRACE_WINDOW_MS = OFFLINE_GRACE_WINDOW_DAYS * 24 * 60 * 60 * 1000;

export const PLAN_CATALOG: Record<PaidPlanId, PlanPricingTier> = {
  standard: {
    id: 'standard',
    name: 'Standard',
    tagline: 'Core GST billing, ledgers, stock summary, charges & Excel import for 1 Windows PC',
    maxDevices: 1,
    deviceLabel: '1 windows PC access',
    pricing: {
      monthly: 499,
      yearly: 4999,
      lifetime: 24999
    },
    features: [
      '1 windows PC access',
      'GST Invoices',
      'Party-wise Ledger Reports',
      'Item-wise Stock Summary',
      'On-invoice Charges module',
      'Import from Excel ( BETA )',
      'Export workspace data'
    ]
  },
  professional: {
    id: 'professional',
    name: 'Professional',
    tagline: 'Multi-PC access, dual sync, full GSTR/HSN compliance, inventory modules & GST workspace linking',
    maxDevices: 5,
    deviceLabel: 'Multiple windows PC access',
    pricing: {
      monthly: 999,
      yearly: 9999,
      lifetime: 49999
    },
    features: [
      'All included in Standard plan',
      'Multiple windows PC access',
      'Online and Offline dual sync',
      'HSN-wise Summary',
      'GSTR-1, 2B/2A, 3B reports',
      'Purchase Order, Stock groups, and Godown modules',
      'Connect one registered GST workspace to another unregistered GST workspace',
      'Generate GST Invoice in unregistered GST workspace connected with GST registered workspace'
    ]
  }
};

export const ENTITLEMENT_LABELS: Record<
  EntitlementKey,
  { title: string; description: string; requiredPlan: 'Standard' | 'Professional' }
> = {
  multiPcAccess: {
    title: 'Multiple Windows PC Access',
    description: 'Use ZenterPrime simultaneously across multiple Windows PCs under your account license.',
    requiredPlan: 'Professional'
  },
  dualSync: {
    title: 'Online & Offline Dual Sync',
    description: 'Automatically synchronize offline changes with the central cloud workspace when reconnecting.',
    requiredPlan: 'Professional'
  },
  hsnSummary: {
    title: 'HSN-wise Summary',
    description: 'Generate HSN-wise outward and inward tax summaries for GST filing.',
    requiredPlan: 'Professional'
  },
  gstrReports: {
    title: 'GSTR-1, 2B/2A & 3B Reports',
    description: 'Access full GSTR-1, GSTR-2B/2A, and GSTR-3B compliance reports and exports.',
    requiredPlan: 'Professional'
  },
  purchaseOrders: {
    title: 'Purchase Orders',
    description: 'Create, track, and convert Purchase Orders directly into Purchase Bills.',
    requiredPlan: 'Professional'
  },
  stockGroups: {
    title: 'Stock Groups',
    description: 'Organize inventory into structured Stock Groups for catalog and valuation control.',
    requiredPlan: 'Professional'
  },
  godowns: {
    title: 'Godown Management',
    description: 'Manage stock across multiple godowns and warehouse locations.',
    requiredPlan: 'Professional'
  },
  workspaceExport: {
    title: 'Workspace Data Export',
    description: 'Export complete workspace ledgers, invoices, bills, and inventory snapshots.',
    requiredPlan: 'Standard'
  },
  gstPartnerConnect: {
    title: 'GST Partner Workspace Connection',
    description: 'Link a registered GST workspace with an unregistered workspace for compliant billing.',
    requiredPlan: 'Professional'
  },
  gstPartnerInvoicing: {
    title: 'Partner GST Invoicing',
    description: 'Generate GST invoices inside an unregistered workspace connected with a registered GST workspace.',
    requiredPlan: 'Professional'
  }
};

export function isActivePaidLifecycleState(state: LicenseLifecycleState): boolean {
  return state === 'active_monthly' || state === 'active_yearly' || state === 'active_lifetime';
}

export function isDeveloperFlagEnabled(value: unknown): boolean {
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

export function normalizePlanId(rawPlan?: string | null): LicensePlanId {
  const val = String(rawPlan || '').trim().toLowerCase();
  if (val === 'professional' || val === 'advanced' || val === 'pro' || val === 'trial_professional') {
    return 'professional';
  }
  if (val === 'standard' || val === 'basic' || val === 'silver' || val === 'trial_standard') {
    return 'standard';
  }
  if (val === 'trial' || val === 'evaluation') return 'trial';
  return 'none';
}

export function parseTrialPlanFromProfile(rawLicenseType?: string | null): PaidPlanId | null {
  const val = String(rawLicenseType || '').trim().toLowerCase();
  if (val === 'trial_professional') return 'professional';
  if (val === 'trial_standard') return 'standard';
  return null;
}

const TRIAL_PLAN_STORAGE_PREFIX = 'zenter_trial_plan_';

export function getStoredTrialPlan(userId?: string | null): PaidPlanId | null {
  if (typeof window === 'undefined' || !userId) return null;
  try {
    const val = localStorage.getItem(`${TRIAL_PLAN_STORAGE_PREFIX}${userId}`);
    if (val === 'standard' || val === 'professional') return val;
  } catch {}
  return null;
}

export function saveStoredTrialPlan(userId: string, plan: PaidPlanId): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    localStorage.setItem(`${TRIAL_PLAN_STORAGE_PREFIX}${userId}`, plan);
  } catch {}
}

export async function fetchAccountTrialPlan(userId: string): Promise<PaidPlanId | null> {
  if (!userId) return null;
  const cached = getStoredTrialPlan(userId);
  if (isEffectivelyOffline()) {
    return cached;
  }
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('license_type')
      .eq('id', userId)
      .maybeSingle();

    if (!error && data) {
      const fromProfile = parseTrialPlanFromProfile(data.license_type);
      if (fromProfile) {
        saveStoredTrialPlan(userId, fromProfile);
        return fromProfile;
      }
      // Explicitly unselected ('evaluation' / empty) on server overrides stale local cache
      const rawType = String(data.license_type || '').trim().toLowerCase();
      if (!rawType || rawType === 'evaluation' || rawType === 'trial') {
        return cached;
      }
    }
  } catch {}
  return cached;
}

export async function persistAccountTrialPlan(
  userId: string,
  plan: PaidPlanId
): Promise<{ success: boolean; error?: string }> {
  if (!userId) {
    return { success: false, error: 'Account session not found.' };
  }
  const dbValue = plan === 'professional' ? 'trial_professional' : 'trial_standard';
  saveStoredTrialPlan(userId, plan);

  if (!isEffectivelyOffline()) {
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ license_type: dbValue })
        .eq('id', userId);
      if (error) {
        console.warn('[Licensing] Could not persist trial plan to profiles.license_type:', error.message);
      }
    } catch (err: any) {
      console.warn('[Licensing] Error persisting trial plan to profile:', err?.message || err);
    }
  }

  return { success: true };
}

export function computeEntitlements(
  lifecycleState: LicenseLifecycleState,
  plan: LicensePlanId
): LicenseEntitlements {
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
      maxWorkspaces: null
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
      maxWorkspaces: null
    };
  }

  // expired, cancelled, revoked, pending_activation, no_paid_license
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
    maxWorkspaces: 1
  };
}

export function formatLifecycleStateLabel(state: LicenseLifecycleState): string {
  switch (state) {
    case 'active_monthly':
      return 'Active (Monthly)';
    case 'active_yearly':
      return 'Active (Yearly)';
    case 'active_lifetime':
      return 'Active (Lifetime)';
    case 'trial':
      return '14-Day Free Trial';
    case 'pending_activation':
      return 'Pending Activation';
    case 'expired':
      return 'Expired';
    case 'cancelled':
      return 'Cancelled';
    case 'revoked':
      return 'Revoked';
    case 'no_paid_license':
    default:
      return 'No Active License';
  }
}

export function normalizeLicenseKey(rawKey: string): string {
  return String(rawKey || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function validateLicenseKeyFormat(rawKey: string): { valid: boolean; error?: string; normalized: string } {
  const normalized = normalizeLicenseKey(rawKey);
  if (!normalized) {
    return { valid: false, normalized, error: 'Please enter a license activation key.' };
  }
  if (normalized.length < 6 || normalized.length > 64 || !/^[A-Z0-9-]+$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'License key format is invalid. Use letters, numbers, and hyphens as shown on the ZenterPrime website.'
    };
  }
  return { valid: true, normalized };
}

export function maskLicenseKey(rawKey?: string | null): string | null {
  if (!rawKey) return null;
  const clean = rawKey.trim();
  if (clean.length < 6) return '****';
  return `${clean.slice(0, 4)}-****-${clean.slice(-4)}`;
}

/* ========================================================================== */
/* Device Fingerprint & Friendly Name (For License Beacon Seat Tracking)      */
/* ========================================================================== */

const DEVICE_FINGERPRINT_KEY = 'zenter_beacon_device_fingerprint_v1';

export function getOrCreateDeviceFingerprint(): string {
  if (typeof window === 'undefined') {
    return 'server-runtime';
  }
  try {
    const existing = localStorage.getItem(DEVICE_FINGERPRINT_KEY);
    if (existing && existing.trim().length >= 12) {
      return existing.trim();
    }
    let generated = '';
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      generated = `zp-dev-${crypto.randomUUID()}`;
    } else {
      generated = `zp-dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    }
    localStorage.setItem(DEVICE_FINGERPRINT_KEY, generated);
    return generated;
  } catch {
    return `zp-dev-ephemeral-${Date.now().toString(36)}`;
  }
}

export function getLicenseDeviceName(): string {
  const isElectronEnv =
    (typeof window !== 'undefined' && Boolean(window.electronAPI?.isElectron)) ||
    (typeof navigator !== 'undefined' && navigator.userAgent.includes('Electron'));

  if (typeof navigator === 'undefined') {
    return isElectronEnv ? 'Windows PC (ZenterPrime Desktop)' : 'Web Browser';
  }

  const ua = navigator.userAgent;
  const platform = typeof window !== 'undefined' ? window.electronAPI?.platform : undefined;
  let os = 'Desktop';
  if (platform === 'win32' || ua.includes('Win')) os = 'Windows PC';
  else if (platform === 'darwin' || ua.includes('Mac')) os = 'macOS';
  else if (platform === 'linux' || ua.includes('Linux')) os = 'Linux PC';

  if (isElectronEnv) {
    return `${os} (ZenterPrime Desktop)`;
  }

  let browser = 'Browser';
  if (ua.includes('Edg')) browser = 'Edge';
  else if (ua.includes('Chrome')) browser = 'Chrome';
  else if (ua.includes('Firefox')) browser = 'Firefox';
  else if (ua.includes('Safari')) browser = 'Safari';

  return `${os} (${browser})`;
}

/* ========================================================================== */
/* Authoritative Runtime Entitlement Store (For Non-React Services)           */
/* ========================================================================== */

let activeRuntimeLicense: { userId: string; snapshot: AccountLicenseSnapshot } | null = null;

export function setActiveRuntimeLicense(userId: string, snapshot: AccountLicenseSnapshot): void {
  if (!userId || !snapshot || snapshot.userId !== userId) {
    activeRuntimeLicense = null;
    return;
  }
  // Reject unsigned/client-fabricated snapshots from becoming active runtime entitlements
  if (!snapshot.entitlementToken || !snapshot.entitlementToken.startsWith('v2.')) {
    activeRuntimeLicense = null;
    return;
  }
  activeRuntimeLicense = { userId, snapshot };
}

export function clearActiveRuntimeLicense(): void {
  activeRuntimeLicense = null;
}

export function getActiveRuntimeLicense(): AccountLicenseSnapshot | null {
  return activeRuntimeLicense?.snapshot || null;
}

/**
 * Authoritative runtime entitlement check used by services outside React
 * (e.g. dualSync in lib/syncEngine.ts, GST partner linking in utils/helpers.ts).
 */
export function isEntitlementAuthorized(feature: EntitlementKey): boolean {
  if (!activeRuntimeLicense?.snapshot) {
    return false;
  }
  const snap = activeRuntimeLicense.snapshot;
  if (!snap.entitlementToken || !snap.entitlementToken.startsWith('v2.')) {
    return false;
  }
  if (snap.isDeveloper) return true;
  if (snap.beacon && (snap.beacon.status === 'transfer_required' || snap.beacon.status === 'revoked')) {
    return false;
  }
  if (
    snap.lifecycleState === 'expired' ||
    snap.lifecycleState === 'cancelled' ||
    snap.lifecycleState === 'revoked' ||
    snap.lifecycleState === 'no_paid_license' ||
    snap.lifecycleState === 'pending_activation'
  ) {
    return false;
  }
  if (isActivePaidLifecycleState(snap.lifecycleState)) {
    if (snap.paymentVerified === false || snap.approved === false) {
      return false;
    }
  }
  const nowMs = Date.now();
  if (snap.billingCycle !== 'lifetime' && snap.expiresAt) {
    const expMs = Date.parse(snap.expiresAt);
    if (Number.isNaN(expMs) || nowMs >= expMs) {
      return false;
    }
  }
  return Boolean(snap.entitlements?.[feature]);
}

/* ========================================================================== */
/* User-Scoped Offline License Cache (Bounded Grace Window + Isolation)       */
/* ========================================================================== */

const SIGNED_LICENSE_CACHE_PREFIX = 'zenter_signed_license_cache_';

interface StoredSignedLicenseEnvelope {
  userId: string;
  cachedAt: string;
  entitlementToken: string;
  offlineGraceUntil?: string | null;
  // Non-authoritative display metadata only; NEVER trusted for authorization.
  snapshot?: Partial<AccountLicenseSnapshot>;
}

export function computeOfflineGraceUntil(snapshot: AccountLicenseSnapshot, nowMs: number = Date.now()): string | null {
  const graceCapMs = nowMs + OFFLINE_GRACE_WINDOW_MS;
  if (snapshot.isDeveloper) {
    return new Date(graceCapMs).toISOString();
  }
  if (
    !isActivePaidLifecycleState(snapshot.lifecycleState) &&
    snapshot.lifecycleState !== 'trial'
  ) {
    return null;
  }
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

export function buildSnapshotFromVerifiedClaims(
  claims: VerifiedEntitlementClaims,
  entitlementToken: string,
  extraDisplay?: { activeDevices?: BeaconDevice[]; signature?: string }
): AccountLicenseSnapshot {
  const isDev = Boolean(claims.isDeveloper);
  const effectiveLifecycle: LicenseLifecycleState = isDev ? 'active_lifetime' : claims.lifecycleState;
  const effectivePlan: LicensePlanId = isDev ? 'professional' : normalizePlanId(claims.plan);
  const entitlements = computeEntitlements(effectiveLifecycle, effectivePlan);

  return {
    serverTime: claims.serverTime || claims.issuedAt,
    userId: claims.userId,
    email: String(claims.email || '').toLowerCase(),
    licenseId: claims.licenseId ?? null,
    licenseKeyMasked: claims.licenseKeyMasked ?? null,
    lifecycleState: effectiveLifecycle,
    plan: effectivePlan,
    billingCycle: isDev ? 'lifetime' : claims.billingCycle,
    priceInr: claims.priceInr ?? null,
    startsAt: claims.startsAt ?? null,
    expiresAt: isDev ? null : (claims.expiresAt ?? null),
    trialStart: isDev ? null : (claims.trialStart ?? null),
    trialEnd: isDev ? null : (claims.trialEnd ?? null),
    trialActive: isDev ? false : Boolean(claims.trialActive),
    isDeveloper: isDev,
    workspaceCount: typeof claims.workspaceCount === 'number' ? claims.workspaceCount : 0,
    entitlements,
    beacon: {
      status: isDev ? 'authorized' : claims.beaconStatus,
      maxDevices: isDev ? Math.max(5, claims.maxDevices || 5) : (claims.maxDevices || entitlements.maxDevices),
      activeDevices: Array.isArray(extraDisplay?.activeDevices) ? extraDisplay!.activeDevices : []
    },
    paymentVerified: Boolean(claims.paymentVerified),
    approved: Boolean(claims.approved),
    signedAt: claims.issuedAt,
    offlineGraceUntil: claims.offlineGraceUntil ?? null,
    signature: extraDisplay?.signature,
    entitlementToken
  };
}

export function saveSignedLicenseCache(userId: string, snapshot: AccountLicenseSnapshot): void {
  if (typeof window === 'undefined' || !userId || snapshot.userId !== userId) return;
  // Never persist an unsigned snapshot as an offline entitlement
  if (!snapshot.entitlementToken || !snapshot.entitlementToken.startsWith('v2.')) return;
  try {
    // Purge any OTHER user's cached license envelope immediately (strict account isolation)
    const targetKey = `${SIGNED_LICENSE_CACHE_PREFIX}${userId}`;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(SIGNED_LICENSE_CACHE_PREFIX) && k !== targetKey) {
        localStorage.removeItem(k);
      }
    }

    const envelope: StoredSignedLicenseEnvelope = {
      userId,
      cachedAt: new Date().toISOString(),
      entitlementToken: snapshot.entitlementToken,
      offlineGraceUntil: snapshot.offlineGraceUntil ?? null
    };
    localStorage.setItem(targetKey, JSON.stringify(envelope));
  } catch {
    // Ignore storage quota errors
  }
}

export async function validateOfflineLicenseEnvelope(
  userId: string,
  envelope: StoredSignedLicenseEnvelope | null,
  nowMs: number = Date.now(),
  options?: { publicKeyPem?: string | null; lastObservedMs?: number }
): Promise<OfflineLicenseValidationResult> {
  if (!envelope) {
    return { valid: false, reason: 'no_cache' };
  }
  if (!userId || envelope.userId !== userId) {
    return { valid: false, reason: 'user_mismatch' };
  }

  const token =
    typeof envelope.entitlementToken === 'string' && envelope.entitlementToken.trim()
      ? envelope.entitlementToken.trim()
      : typeof envelope.snapshot?.entitlementToken === 'string'
      ? envelope.snapshot.entitlementToken.trim()
      : '';

  // Reject any legacy or forged cache entry lacking a cryptographically signed v2 entitlement token
  if (!token || !token.startsWith('v2.')) {
    return { valid: false, reason: 'invalid_signature' };
  }

  const verification = await verifySignedEntitlementToken(token, userId, {
    publicKeyPem: options?.publicKeyPem,
    nowMs,
    lastObservedMs: options?.lastObservedMs,
    allowInactive: false,
    enforceOfflineGrace: true
  });

  if (!verification.valid || !verification.claims) {
    const reason =
      verification.reason === 'malformed_token'
        ? 'invalid_signature'
        : verification.reason || 'invalid_signature';
    const verifiedClaimsSnapshot = verification.claims
      ? buildSnapshotFromVerifiedClaims(verification.claims, token)
      : undefined;
    return {
      valid: false,
      reason,
      snapshot:
        reason === 'license_expired' && verifiedClaimsSnapshot
          ? {
              ...verifiedClaimsSnapshot,
              lifecycleState: 'expired',
              entitlements: computeEntitlements('expired', verifiedClaimsSnapshot.plan)
            }
          : verifiedClaimsSnapshot,
      offlineGraceUntil: verification.claims?.offlineGraceUntil ?? null
    };
  }

  const authoritativeSnapshot = buildSnapshotFromVerifiedClaims(verification.claims, token);
  return {
    valid: true,
    snapshot: authoritativeSnapshot,
    offlineGraceUntil: verification.claims.offlineGraceUntil ?? null
  };
}

export async function readValidOfflineLicenseCache(
  userId: string,
  nowMs: number = Date.now(),
  options?: { publicKeyPem?: string | null; lastObservedMs?: number }
): Promise<OfflineLicenseValidationResult> {
  if (typeof window === 'undefined' || !userId) {
    return { valid: false, reason: 'no_cache' };
  }
  try {
    const raw = localStorage.getItem(`${SIGNED_LICENSE_CACHE_PREFIX}${userId}`);
    if (!raw) return { valid: false, reason: 'no_cache' };
    const parsed = JSON.parse(raw) as StoredSignedLicenseEnvelope;
    return await validateOfflineLicenseEnvelope(userId, parsed, nowMs, options);
  } catch {
    return { valid: false, reason: 'no_cache' };
  }
}

/**
 * Purges ALL cached account licensing, trial, edition, and runtime entitlement state.
 * Must be called on logout and whenever switching authenticated user accounts.
 */
export async function clearAllAccountLicenseCache(userId?: string | null): Promise<void> {
  clearActiveRuntimeLicense();

  if (typeof window !== 'undefined') {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (
          k.startsWith(SIGNED_LICENSE_CACHE_PREFIX) ||
          k === 'zenter_trial_created_at' ||
          k === 'zenter_trial_expires_at' ||
          k === 'zenter_license_type' ||
          k === 'zenter_license_status' ||
          k === 'zenter_edition' ||
          k === 'zenter_backend_active' ||
          k === 'zenter_dev_cred_verified'
        ) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => {
        try {
          localStorage.removeItem(k);
        } catch {}
      });
    } catch {}

    // Also clear Electron main-process tamper-evident license cache if present
    try {
      const electronLicense = window.electronAPI?.license;
      if (electronLicense && typeof electronLicense.clearCache === 'function') {
        await electronLicense.clearCache({ userId: userId || undefined });
      }
    } catch {}
  }
}

/* ========================================================================== */
/* Authoritative Backend / Electron License API Callers                       */
/* ========================================================================== */

export interface LicenseApiResponse {
  success: boolean;
  snapshot?: AccountLicenseSnapshot;
  code?: string;
  error?: string;
  offlineFallback?: boolean;
  offlineValidation?: OfflineLicenseValidationResult;
  isNetworkFailure?: boolean;
}

async function getCurrentSessionToken(): Promise<{ token: string | null; userId: string | null }> {
  try {
    const { data } = await supabase.auth.getSession();
    return {
      token: data?.session?.access_token || null,
      userId: data?.session?.user?.id || null
    };
  } catch {
    return { token: null, userId: null };
  }
}

function getElectronLicenseBridge() {
  if (typeof window !== 'undefined' && window.electronAPI?.isElectron && window.electronAPI?.license) {
    return window.electronAPI.license;
  }
  return null;
}

function resolveConfiguredApiBaseUrl(): string {
  try {
    const envUrl = String((import.meta as any)?.env?.VITE_API_URL || '').trim();
    if (/^https?:\/\//i.test(envUrl)) {
      return envUrl.replace(/\/+$/, '');
    }
  } catch {}
  if (typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin)) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return '';
}

export function normalizeSnapshotFromServer(raw: any): AccountLicenseSnapshot | null {
  if (!raw || typeof raw !== 'object' || !raw.userId) return null;
  const isDeveloper = isDeveloperFlagEnabled(raw.isDeveloper);
  const plan: LicensePlanId = isDeveloper ? 'professional' : normalizePlanId(raw.plan);
  const lifecycleState: LicenseLifecycleState = isDeveloper
    ? 'active_lifetime'
    : ((raw.lifecycleState || 'no_paid_license') as LicenseLifecycleState);
  const billingCycle: BillingCycle = isDeveloper ? 'lifetime' : (raw.billingCycle || null);
  const expiresAt: string | null = isDeveloper ? null : (raw.expiresAt || null);
  const entitlements = computeEntitlements(lifecycleState, plan);
  const beaconRaw = raw.beacon || {};

  const snapshot: AccountLicenseSnapshot = {
    serverTime: raw.serverTime || new Date().toISOString(),
    userId: String(raw.userId),
    email: String(raw.email || '').toLowerCase(),
    licenseId: raw.licenseId ? String(raw.licenseId) : null,
    licenseKeyMasked: raw.licenseKeyMasked ? String(raw.licenseKeyMasked) : null,
    lifecycleState,
    plan,
    billingCycle,
    priceInr: typeof raw.priceInr === 'number' ? raw.priceInr : null,
    startsAt: raw.startsAt || null,
    expiresAt,
    trialStart: isDeveloper ? null : (raw.trialStart || null),
    trialEnd: isDeveloper ? null : (raw.trialEnd || null),
    trialActive: isDeveloper ? false : Boolean(raw.trialActive),
    isDeveloper,
    workspaceCount: typeof raw.workspaceCount === 'number' ? raw.workspaceCount : 0,
    entitlements,
    beacon: {
      status: isDeveloper ? 'authorized' : ((beaconRaw.status || 'not_applicable') as LicenseBeaconStatus),
      maxDevices: isDeveloper
        ? Math.max(5, typeof beaconRaw.maxDevices === 'number' ? beaconRaw.maxDevices : 5)
        : (typeof beaconRaw.maxDevices === 'number' ? beaconRaw.maxDevices : entitlements.maxDevices),
      activeDevices: Array.isArray(beaconRaw.activeDevices) ? beaconRaw.activeDevices : []
    },
    paymentVerified: raw.paymentVerified !== undefined ? Boolean(raw.paymentVerified) : undefined,
    approved: raw.approved !== undefined ? Boolean(raw.approved) : undefined,
    signedAt: raw.signedAt,
    offlineGraceUntil: raw.offlineGraceUntil ?? null,
    signature: raw.signature,
    entitlementToken: typeof raw.entitlementToken === 'string' ? raw.entitlementToken : undefined
  };

  return snapshot;
}

async function verifyAndBuildAuthoritativeSnapshot(
  rawSnap: any,
  expectedUserId: string
): Promise<{ valid: boolean; snapshot?: AccountLicenseSnapshot; error?: string }> {
  const normalized = normalizeSnapshotFromServer(rawSnap);
  if (!normalized || normalized.userId !== expectedUserId) {
    return { valid: false, error: 'License response account mismatch.' };
  }
  if (!normalized.entitlementToken || !normalized.entitlementToken.startsWith('v2.')) {
    return { valid: false, error: 'Missing cryptographic license entitlement signature from server.' };
  }

  const publicKeyPem = await ensureLicensePublicKeyLoaded();
  if (!publicKeyPem) {
    return { valid: false, error: 'Unable to load license verification key from server.' };
  }

  const check = await verifySignedEntitlementToken(normalized.entitlementToken, expectedUserId, {
    publicKeyPem,
    allowInactive: true,
    enforceOfflineGrace: false
  });
  if (!check.valid || !check.claims) {
    return {
      valid: false,
      error: 'License entitlement signature verification failed. Please retry.'
    };
  }

  return {
    valid: true,
    snapshot: buildSnapshotFromVerifiedClaims(check.claims, normalized.entitlementToken, {
      activeDevices: normalized.beacon.activeDevices,
      signature: normalized.signature
    })
  };
}

async function postLicenseEndpoint(
  endpoint: string,
  token: string,
  expectedUserId: string,
  body: Record<string, any>
): Promise<LicenseApiResponse> {
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify(body)
    });

    const text = await response.text();
    let parsed: any = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }

    if (response.ok && parsed?.success) {
      const verified = await verifyAndBuildAuthoritativeSnapshot(parsed.snapshot || parsed, expectedUserId);
      if (verified.valid && verified.snapshot) {
        return { success: true, snapshot: verified.snapshot };
      }
      return {
        success: false,
        code: 'INVALID_ENTITLEMENT_SIGNATURE',
        error: verified.error || 'Server license response failed cryptographic verification.',
        isNetworkFailure: false
      };
    }

    return {
      success: false,
      code: parsed?.code,
      error: parsed?.error || `License service request failed (HTTP ${response.status}).`,
      isNetworkFailure: response.status >= 502 && response.status <= 504
    };
  } catch {
    return {
      success: false,
      error: 'Unable to reach ZenterPrime licensing server. Check your internet connection.',
      isNetworkFailure: true
    };
  }
}

export async function fetchAccountLicenseState(expectedUserId?: string | null): Promise<LicenseApiResponse> {
  const { token, userId: sessionUserId } = await getCurrentSessionToken();
  const effectiveUserId = expectedUserId || sessionUserId;
  if (!token || !effectiveUserId) {
    return { success: false, code: 'UNAUTHENTICATED', error: 'Authentication required.' };
  }

  const deviceFingerprint = getOrCreateDeviceFingerprint();
  const deviceName = getLicenseDeviceName();
  const electronBridge = getElectronLicenseBridge();
  const offlineNow = isEffectivelyOffline();
  const apiBaseUrl = resolveConfiguredApiBaseUrl();

  if (electronBridge) {
    try {
      const res = await electronBridge.status({
        token,
        supabaseUrl: SUPABASE_URL,
        supabaseAnonKey: SUPABASE_ANON_KEY,
        apiBaseUrl,
        deviceFingerprint,
        deviceName,
        offlineHint: offlineNow
      });
      if (res?.success && res.snapshot) {
        const snap = normalizeSnapshotFromServer(res.snapshot);
        if (snap && snap.userId === effectiveUserId && snap.entitlementToken?.startsWith('v2.')) {
          if (!res.offlineFallback && !(res as any).electronDirectVerified) {
            saveSignedLicenseCache(effectiveUserId, snap);
          }
          return {
            success: true,
            snapshot: snap,
            offlineFallback: Boolean(res.offlineFallback),
            offlineValidation: res.offlineValidation
          };
        }
      }
      return {
        success: false,
        code: res?.code,
        error: res?.error || 'Could not verify account license state.',
        offlineFallback: Boolean(res?.offlineFallback),
        offlineValidation: res?.offlineValidation,
        isNetworkFailure: Boolean(res?.isNetworkFailure)
      };
    } catch {
      // Fall through to cryptographically verified offline check below
    }
  } else if (!offlineNow) {
    const apiRes = await postLicenseEndpoint('/api/license/status', token, effectiveUserId, {
      deviceFingerprint,
      deviceName
    });
    if (apiRes.success && apiRes.snapshot && apiRes.snapshot.userId === effectiveUserId) {
      saveSignedLicenseCache(effectiveUserId, apiRes.snapshot);
      return apiRes;
    }
    // Fail closed on any non-network error (e.g. 401/403/500/invalid signature) — never bypass backend verification!
    if (!apiRes.isNetworkFailure) {
      return apiRes;
    }
  }

  // Offline cryptographic entitlement verification (strictly user-scoped & signature-verified)
  const offlineCheck = await readValidOfflineLicenseCache(effectiveUserId);
  if (offlineCheck.valid && offlineCheck.snapshot) {
    return {
      success: true,
      snapshot: offlineCheck.snapshot,
      offlineFallback: true,
      offlineValidation: offlineCheck
    };
  }

  return {
    success: false,
    code:
      offlineCheck.reason === 'offline_grace_expired'
        ? 'OFFLINE_GRACE_EXPIRED'
        : offlineCheck.reason === 'clock_tampered'
        ? 'CLOCK_TAMPERED'
        : offlineCheck.reason === 'invalid_signature'
        ? 'INVALID_OFFLINE_SIGNATURE'
        : 'OFFLINE_UNVERIFIED',
    error:
      offlineCheck.reason === 'offline_grace_expired'
        ? 'Your 7-day offline verification window has ended. Connect to the internet to revalidate your license.'
        : offlineCheck.reason === 'clock_tampered'
        ? 'System clock rollback detected. Restore accurate date & time and reconnect to verify your license.'
        : offlineCheck.reason === 'license_expired'
        ? 'Your license or trial has expired. Connect to the internet to renew or activate a key.'
        : 'Internet connection is required to verify your account license with ZenterPrime.',
    offlineFallback: true,
    offlineValidation: offlineCheck,
    isNetworkFailure: true
  };
}

export async function activateLicenseKey(
  rawLicenseKey: string,
  options?: { forceTransfer?: boolean }
): Promise<LicenseApiResponse> {
  const format = validateLicenseKeyFormat(rawLicenseKey);
  if (!format.valid) {
    return { success: false, code: 'INVALID_KEY_FORMAT', error: format.error };
  }

  const { token, userId } = await getCurrentSessionToken();
  if (!token || !userId) {
    return {
      success: false,
      code: 'UNAUTHENTICATED',
      error: 'Please sign in to your ZenterPrime account before activating a license key.'
    };
  }

  if (isEffectivelyOffline()) {
    return {
      success: false,
      code: 'OFFLINE',
      error: 'An active internet connection is required to verify and activate a license key.',
      isNetworkFailure: true
    };
  }

  const deviceFingerprint = getOrCreateDeviceFingerprint();
  const deviceName = getLicenseDeviceName();
  const electronBridge = getElectronLicenseBridge();
  const apiBaseUrl = resolveConfiguredApiBaseUrl();

  if (electronBridge) {
    const res = await electronBridge.activate({
      token,
      supabaseUrl: SUPABASE_URL,
      supabaseAnonKey: SUPABASE_ANON_KEY,
      apiBaseUrl,
      licenseKey: format.normalized,
      deviceFingerprint,
      deviceName,
      forceTransfer: Boolean(options?.forceTransfer)
    });
    if (res?.success && res.snapshot) {
      const snap = normalizeSnapshotFromServer(res.snapshot);
      if (snap && snap.userId === userId && snap.entitlementToken?.startsWith('v2.')) {
        if (!(res as any).electronDirectVerified) {
          saveSignedLicenseCache(userId, snap);
        }
        return { success: true, snapshot: snap };
      }
    }
    return {
      success: false,
      code: res?.code,
      error: res?.error || 'License activation failed. Please check your key and try again.'
    };
  }

  const apiRes = await postLicenseEndpoint('/api/license/activate', token, userId, {
    licenseKey: format.normalized,
    deviceFingerprint,
    deviceName,
    forceTransfer: Boolean(options?.forceTransfer)
  });

  if (apiRes.success && apiRes.snapshot && apiRes.snapshot.userId === userId) {
    saveSignedLicenseCache(userId, apiRes.snapshot);
  }
  return apiRes;
}

export async function sendLicenseBeaconHeartbeat(): Promise<LicenseApiResponse> {
  const { token, userId } = await getCurrentSessionToken();
  if (!token || !userId || isEffectivelyOffline()) {
    return { success: false, isNetworkFailure: true };
  }

  const deviceFingerprint = getOrCreateDeviceFingerprint();
  const deviceName = getLicenseDeviceName();
  const electronBridge = getElectronLicenseBridge();
  const apiBaseUrl = resolveConfiguredApiBaseUrl();

  if (electronBridge) {
    const res = await electronBridge.heartbeat({
      token,
      supabaseUrl: SUPABASE_URL,
      supabaseAnonKey: SUPABASE_ANON_KEY,
      apiBaseUrl,
      deviceFingerprint,
      deviceName
    });
    if (res?.success && res.snapshot) {
      const snap = normalizeSnapshotFromServer(res.snapshot);
      if (snap && snap.userId === userId && snap.entitlementToken?.startsWith('v2.')) {
        if (!(res as any).electronDirectVerified) {
          saveSignedLicenseCache(userId, snap);
        }
        return { success: true, snapshot: snap };
      }
    }
    return { success: false, code: res?.code, error: res?.error };
  }

  const apiRes = await postLicenseEndpoint('/api/license/beacon/heartbeat', token, userId, {
    deviceFingerprint,
    deviceName
  });
  if (apiRes.success && apiRes.snapshot && apiRes.snapshot.userId === userId) {
    saveSignedLicenseCache(userId, apiRes.snapshot);
  }
  return apiRes;
}

export async function transferLicenseBeaconSeat(releaseDeviceId?: string): Promise<LicenseApiResponse> {
  const { token, userId } = await getCurrentSessionToken();
  if (!token || !userId) {
    return { success: false, code: 'UNAUTHENTICATED', error: 'Authentication required.' };
  }
  if (isEffectivelyOffline()) {
    return {
      success: false,
      code: 'OFFLINE',
      error: 'An internet connection is required to transfer your license seat to this PC.',
      isNetworkFailure: true
    };
  }

  const deviceFingerprint = getOrCreateDeviceFingerprint();
  const deviceName = getLicenseDeviceName();
  const electronBridge = getElectronLicenseBridge();
  const apiBaseUrl = resolveConfiguredApiBaseUrl();

  if (electronBridge) {
    const res = await electronBridge.transfer({
      token,
      supabaseUrl: SUPABASE_URL,
      supabaseAnonKey: SUPABASE_ANON_KEY,
      apiBaseUrl,
      deviceFingerprint,
      deviceName,
      releaseDeviceId: releaseDeviceId || null
    });
    if (res?.success && res.snapshot) {
      const snap = normalizeSnapshotFromServer(res.snapshot);
      if (snap && snap.userId === userId && snap.entitlementToken?.startsWith('v2.')) {
        if (!(res as any).electronDirectVerified) {
          saveSignedLicenseCache(userId, snap);
        }
        return { success: true, snapshot: snap };
      }
    }
    return { success: false, code: res?.code, error: res?.error || 'Could not transfer license seat.' };
  }

  const apiRes = await postLicenseEndpoint('/api/license/beacon/transfer', token, userId, {
    deviceFingerprint,
    deviceName,
    releaseDeviceId: releaseDeviceId || null
  });
  if (apiRes.success && apiRes.snapshot && apiRes.snapshot.userId === userId) {
    saveSignedLicenseCache(userId, apiRes.snapshot);
  }
  return apiRes;
}
