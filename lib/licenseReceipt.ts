export interface LaunchLicenseReceiptData {
  email: string;
  businessName?: string | null;
  licenseId?: string | null;
  plan?: string | null;
  billingPeriod?: string | null;
  status?: string | null;
  activatedAt?: string | null;
  expiresAt?: string | null;
  createdAt?: string | null;
  plainLicenseKey?: string | null;
  serverNow?: string | null;
  unlockAt?: string | null;
}

interface StashedSessionReceipt {
  userId: string;
  email: string;
  plainLicenseKey: string | null;
  autoDownload: boolean;
  stashedAt: number;
}

const LEGACY_SESSION_RECEIPT_STORAGE_KEY = 'zenter_session_license_receipt';
let inMemoryReceipt: StashedSessionReceipt | null = null;

function purgeLegacySessionStorageReceipt(): void {
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.removeItem(LEGACY_SESSION_RECEIPT_STORAGE_KEY);
    } catch {
      // Ignore storage access errors safely
    }
  }
}

/**
 * Keeps the entered license key strictly in ephemeral JS memory (never written to
 * sessionStorage or localStorage) so an immediate post-login receipt download can include it.
 */
export function stashSessionLicenseKeyForReceipt(params: {
  userId: string;
  email: string;
  plainLicenseKey?: string | null;
  autoDownload?: boolean;
}): void {
  purgeLegacySessionStorageReceipt();
  inMemoryReceipt = {
    userId: String(params.userId || '').trim(),
    email: String(params.email || '').trim().toLowerCase(),
    plainLicenseKey: params.plainLicenseKey ? String(params.plainLicenseKey).trim().toUpperCase() : null,
    autoDownload: Boolean(params.autoDownload),
    stashedAt: Date.now()
  };
}

export function readSessionLicenseKeyForReceipt(
  userId?: string | null,
  email?: string | null
): { plainLicenseKey: string | null; shouldAutoDownload: boolean } {
  purgeLegacySessionStorageReceipt();
  const candidate = inMemoryReceipt;

  if (!candidate) {
    return { plainLicenseKey: null, shouldAutoDownload: false };
  }

  const normalizedUserId = String(userId || '').trim();
  const normalizedEmail = String(email || '').trim().toLowerCase();

  const userMatches = !normalizedUserId || !candidate.userId || candidate.userId === normalizedUserId;
  const emailMatches = !normalizedEmail || !candidate.email || candidate.email === normalizedEmail;

  if (!userMatches && !emailMatches) {
    return { plainLicenseKey: null, shouldAutoDownload: false };
  }

  return {
    plainLicenseKey: candidate.plainLicenseKey || null,
    shouldAutoDownload: Boolean(candidate.autoDownload)
  };
}

export function markSessionReceiptAutoDownloaded(): void {
  purgeLegacySessionStorageReceipt();
  if (inMemoryReceipt) {
    inMemoryReceipt = { ...inMemoryReceipt, autoDownload: false };
  }
}

export function clearSessionLicenseReceipt(): void {
  inMemoryReceipt = null;
  purgeLegacySessionStorageReceipt();
}

function formatIstDateTime(iso?: string | null): string {
  if (!iso) return 'Not specified';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  try {
    return (
      new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true
      }).format(new Date(parsed)) + ' IST'
    );
  } catch {
    return new Date(parsed).toISOString();
  }
}

function formatPlanLabel(plan?: string | null): string {
  const clean = String(plan || '').trim().toLowerCase();
  if (!clean || clean === 'none') return 'Evaluation / Unassigned';
  if (clean === 'trial') return '14-Day Free Trial';
  if (clean === 'advanced' || clean === 'pro' || clean === 'professional') return 'Professional Edition';
  if (clean === 'standard') return 'Standard Edition';
  return clean.charAt(0).toUpperCase() + clean.slice(1) + ' Edition';
}

function formatBillingLabel(billing?: string | null): string {
  const clean = String(billing || '').trim().toLowerCase();
  if (!clean) return 'Not specified';
  if (clean === 'yearly' || clean === 'annual') return 'Yearly';
  if (clean === 'lifetime') return 'Lifetime';
  if (clean === 'monthly') return 'Monthly';
  if (clean === 'trial') return '14-Day Trial';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function formatStatusLabel(status?: string | null): string {
  const clean = String(status || '').trim().toLowerCase();
  if (!clean) return 'Active';
  if (clean === 'active' || clean === 'active_monthly' || clean === 'active_yearly' || clean === 'active_lifetime') {
    return 'Active';
  }
  if (clean === 'pending_activation') return 'Pending Activation';
  if (clean === 'trial') return 'Trial Active';
  return clean.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function buildLicenseReceiptText(info: LaunchLicenseReceiptData): string {
  const email = info.email || 'Unknown';
  const billing = String(info.billingPeriod || '').trim().toLowerCase();
  const validUntil =
    billing === 'lifetime'
      ? 'Lifetime (No Expiration)'
      : info.expiresAt
      ? formatIstDateTime(info.expiresAt)
      : 'Not specified';

  const plainKeyLine = info.plainLicenseKey
    ? info.plainLicenseKey
    : 'Not available (signed in with email/password only; sign in with your License Activation Key to export it in plain text)';

  const lines: string[] = [
    '============================================================',
    '               ZENTERPRIME LICENSE INFORMATION              ',
    '============================================================',
    '',
    `Account Email       : ${email}`,
    ...(info.businessName ? [`Business Name       : ${info.businessName}`] : []),
    `License ID          : ${info.licenseId || 'Trial / Standard Account'}`,
    `License Key (Plain) : ${plainKeyLine}`,
    `Plan / Edition      : ${formatPlanLabel(info.plan)}`,
    `Billing Cycle       : ${formatBillingLabel(info.billingPeriod)}`,
    `License Status      : ${formatStatusLabel(info.status)}`,
    `Activated At        : ${formatIstDateTime(info.activatedAt || info.createdAt)}`,
    `Valid Until         : ${validUntil}`,
    '',
    '------------------------------------------------------------',
    'APPLICATION LAUNCH ACCESS NOTICE',
    '------------------------------------------------------------',
    `Launch Unlock Time  : 31 December 2026, 12:00:00 AM IST`,
    `Verified Server Time: ${formatIstDateTime(info.serverNow || new Date().toISOString())}`,
    '',
    'Your license is safe and linked to your ZenterPrime account.',
    'Application access will unlock automatically on 31 December 2026',
    'at 00:00 IST.',
    '',
    'Keep this file in a secure place for your records.',
    '============================================================',
    ''
  ];

  return lines.join('\r\n');
}

export function downloadLicenseReceiptFile(info: LaunchLicenseReceiptData): string {
  const content = buildLicenseReceiptText(info);
  const safeEmailSlug = String(info.email || 'account')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'account';

  const fileName = `ZenterPrime-License-${safeEmailSlug}.txt`;

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  return fileName;
}
