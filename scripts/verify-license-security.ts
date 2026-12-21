import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  evaluateAccountLicenseState,
  handleLicensePublicKey,
  handleLicenseStatus,
  validateLicenseRecordAuthorization
} from '../server/licenseApiHandlers.js';
import {
  getLicensePublicKeyInfo,
  resetSigningKeyCacheForTests,
  verifyEntitlementTokenServer
} from '../server/licenseSigning.js';
import {
  resetClockWatermarkForTests,
  setRuntimeLicensePublicKey,
  verifySignedEntitlementToken
} from '../lib/licenseCrypto.js';
import {
  clearActiveRuntimeLicense,
  isEntitlementAuthorized,
  setActiveRuntimeLicense,
  validateLicenseKeyFormat,
  validateOfflineLicenseEnvelope
} from '../lib/licensing.js';

const require = createRequire(import.meta.url);
const electronLicense = require('../electron/licenseService.cjs');

interface TestCase {
  name: string;
  fn: () => Promise<void> | void;
}

const tests: TestCase[] = [];
function test(name: string, fn: () => Promise<void> | void) {
  tests.push({ name, fn });
}

const DAY_MS = 24 * 60 * 60 * 1000;
const BASE_NOW = new Date('2026-06-15T10:00:00.000Z');
const USER_A = {
  userId: '11111111-1111-4111-8111-111111111111',
  email: 'customer@example.com',
  createdAt: new Date(BASE_NOW.getTime() - 30 * DAY_MS).toISOString()
};
const USER_B = {
  userId: '22222222-2222-4222-8222-222222222222',
  email: 'other@example.com',
  createdAt: new Date(BASE_NOW.getTime() - 30 * DAY_MS).toISOString()
};

function createMockRes() {
  let statusCode = 200;
  let body: any = null;
  const headers: Record<string, string> = {};
  const res: any = {
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: any) {
      body = payload;
      return res;
    },
    end(raw?: string) {
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
    },
    getStatus: () => statusCode,
    getBody: () => body,
    getHeaders: () => headers
  };
  return res;
}

/* 1. Public Key Endpoint Exposes ONLY Public Key */
test('1. GET /api/license/public-key exposes only SPKI public key (no private key)', async () => {
  resetSigningKeyCacheForTests();
  const req: any = { method: 'GET', headers: {} };
  const res = createMockRes();
  await handleLicensePublicKey(req, res);

  assert.equal(res.getStatus(), 200);
  const payload = res.getBody();
  assert.equal(payload.success, true);
  assert.equal(payload.alg, 'ES256');
  assert.ok(String(payload.publicKeyPem).includes('-----BEGIN PUBLIC KEY-----'));
  assert.ok(!String(payload.publicKeyPem).includes('PRIVATE KEY'));
  assert.ok(!JSON.stringify(payload).includes('PRIVATE KEY'));

  setRuntimeLicensePublicKey(payload.publicKeyPem);
  electronLicense.setRuntimePublicKeyPem(payload.publicKeyPem);
});

/* 2. Valid Paid and Active License */
test('2. Valid paid, approved, active Professional Yearly license is authorized and cryptographically verified', async () => {
  resetClockWatermarkForTests();
  const { publicKeyPem } = getLicensePublicKeyInfo();
  setRuntimeLicensePublicKey(publicKeyPem);

  const snap = evaluateAccountLicenseState({
    auth: USER_A,
    profile: { id: USER_A.userId, trial_start: USER_A.createdAt, trial_end: new Date(BASE_NOW.getTime() - 16 * DAY_MS).toISOString() },
    licenseRows: [
      {
        id: 'lic-pro-1',
        user_id: USER_A.userId,
        email: USER_A.email,
        plan: 'professional',
        billing_cycle: 'yearly',
        status: 'active',
        payment_status: 'captured',
        is_paid: true,
        approval_status: 'approved',
        is_approved: true,
        starts_at: new Date(BASE_NOW.getTime() - 5 * DAY_MS).toISOString(),
        expires_at: new Date(BASE_NOW.getTime() + 360 * DAY_MS).toISOString()
      }
    ],
    workspaceCount: 2,
    now: BASE_NOW
  });

  assert.equal(snap.lifecycleState, 'active_yearly');
  assert.equal(snap.plan, 'professional');
  assert.equal(snap.paymentVerified, true);
  assert.equal(snap.approved, true);
  assert.equal(snap.entitlements.canWrite, true);
  assert.equal(snap.entitlements.gstrReports, true);
  assert.ok(snap.entitlementToken && snap.entitlementToken.startsWith('v2.'));

  const serverVerify = verifyEntitlementTokenServer(snap.entitlementToken);
  assert.equal(serverVerify.valid, true);
  assert.equal(serverVerify.claims?.plan, 'professional');

  const clientVerify = await verifySignedEntitlementToken(snap.entitlementToken, USER_A.userId, {
    publicKeyPem,
    nowMs: BASE_NOW.getTime() + 60_000
  });
  assert.equal(clientVerify.valid, true);
  assert.equal(clientVerify.claims?.paymentVerified, true);
  assert.equal(clientVerify.claims?.approved, true);
});

/* 3. Invalid License Key & Non-Existent License */
test('3. Invalid license key format and non-existent license record are strictly rejected', () => {
  assert.equal(validateLicenseKeyFormat('').valid, false);
  assert.equal(validateLicenseKeyFormat('123').valid, false);
  assert.equal(validateLicenseKeyFormat('ZP$INVALID!').valid, false);
  assert.equal(validateLicenseKeyFormat('ZENT-2026-ABCD-1234').valid, true);

  const missingCheck = validateLicenseRecordAuthorization(null, USER_A, BASE_NOW.getTime());
  assert.equal(missingCheck.authorizedForActiveUse, false);
  assert.equal(missingCheck.authorizedForActivation, false);
  assert.equal(missingCheck.code, 'KEY_NOT_FOUND');
});

/* 4. Unpaid License */
test('4. Unpaid / pending / failed / refunded licenses are rejected for both active use and activation', () => {
  const unpaidVariants = [
    { payment_status: 'unpaid' },
    { payment_status: 'pending' },
    { payment_status: 'failed' },
    { payment_status: 'refunded' },
    { razorpay_payment_status: 'created' },
    { is_paid: false },
    { payment_verified: false },
    { metadata: { payment_status: 'unpaid' } }
  ];

  for (const variant of unpaidVariants) {
    const row = {
      id: 'lic-unpaid',
      user_id: USER_A.userId,
      email: USER_A.email,
      plan: 'professional',
      billing_cycle: 'monthly',
      status: 'active',
      is_active: true,
      expires_at: new Date(BASE_NOW.getTime() + 25 * DAY_MS).toISOString(),
      ...variant
    };

    const check = validateLicenseRecordAuthorization(row, USER_A, BASE_NOW.getTime());
    assert.equal(check.authorizedForActiveUse, false, `Expected active use denied for ${JSON.stringify(variant)}`);
    assert.equal(check.authorizedForActivation, false, `Expected activation denied for ${JSON.stringify(variant)}`);
    assert.equal(check.code, 'PAYMENT_UNVERIFIED');

    const snap = evaluateAccountLicenseState({
      auth: USER_A,
      profile: { id: USER_A.userId, trial_start: USER_A.createdAt, trial_end: new Date(BASE_NOW.getTime() - 16 * DAY_MS).toISOString() },
      licenseRows: [row],
      workspaceCount: 1,
      now: BASE_NOW
    });
    assert.notEqual(snap.lifecycleState, 'active_monthly');
    assert.equal(snap.paymentVerified, false);
    assert.equal(snap.entitlements.canWrite, false);
  }
});

/* 5. Unapproved License */
test('5. Unapproved / rejected / pending-approval licenses are rejected', () => {
  const unapprovedVariants = [
    { approval_status: 'pending' },
    { approval_status: 'rejected' },
    { is_approved: false },
    { approved: false },
    { metadata: { approval_status: 'unapproved' } }
  ];

  for (const variant of unapprovedVariants) {
    const row = {
      id: 'lic-unapproved',
      user_id: USER_A.userId,
      email: USER_A.email,
      plan: 'standard',
      billing_cycle: 'monthly',
      status: 'active',
      payment_status: 'paid',
      expires_at: new Date(BASE_NOW.getTime() + 25 * DAY_MS).toISOString(),
      ...variant
    };
    const check = validateLicenseRecordAuthorization(row, USER_A, BASE_NOW.getTime());
    assert.equal(check.authorizedForActiveUse, false);
    assert.equal(check.authorizedForActivation, false);
    assert.equal(check.code, 'LICENSE_UNAPPROVED');
  }
});

/* 6. Revoked, Cancelled, and Expired Licenses */
test('6. Revoked, suspended, cancelled, and expired licenses deny access and activation', async () => {
  resetClockWatermarkForTests();
  const { publicKeyPem } = getLicensePublicKeyInfo();

  const cases = [
    { status: 'revoked', expectedLifecycle: 'revoked', expectedCode: 'LICENSE_REVOKED' },
    { status: 'suspended', expectedLifecycle: 'revoked', expectedCode: 'LICENSE_REVOKED' },
    { status: 'cancelled', expectedLifecycle: 'cancelled', expectedCode: 'LICENSE_CANCELLED' },
    { status: 'expired', expectedLifecycle: 'expired', expectedCode: 'LICENSE_EXPIRED' },
    {
      status: 'active',
      expires_at: new Date(BASE_NOW.getTime() - 1000).toISOString(),
      expectedLifecycle: 'expired',
      expectedCode: 'LICENSE_EXPIRED'
    }
  ];

  for (const c of cases) {
    const row = {
      id: `lic-${c.status}`,
      user_id: USER_A.userId,
      email: USER_A.email,
      plan: 'professional',
      billing_cycle: 'monthly',
      payment_status: 'paid',
      approval_status: 'approved',
      status: c.status,
      expires_at: c.expires_at || new Date(BASE_NOW.getTime() + 10 * DAY_MS).toISOString()
    };

    const check = validateLicenseRecordAuthorization(row, USER_A, BASE_NOW.getTime());
    assert.equal(check.authorizedForActiveUse, false);
    assert.equal(check.authorizedForActivation, false);
    assert.equal(check.code, c.expectedCode);

    const snap = evaluateAccountLicenseState({
      auth: USER_A,
      profile: { id: USER_A.userId, trial_start: USER_A.createdAt, trial_end: new Date(BASE_NOW.getTime() - 16 * DAY_MS).toISOString() },
      licenseRows: [row],
      workspaceCount: 1,
      now: BASE_NOW
    });
    assert.equal(snap.lifecycleState, c.expectedLifecycle);
    assert.equal(snap.entitlements.canWrite, false);

    // Offline verification must ALSO reject inactive/revoked/expired tokens
    const offlineRes = await verifySignedEntitlementToken(snap.entitlementToken, USER_A.userId, {
      publicKeyPem,
      nowMs: BASE_NOW.getTime()
    });
    assert.equal(offlineRes.valid, false);
  }
});

/* 7. Ownership Mismatch (Another Account's License) */
test('7. License owned by another userId or email is rejected and never granted', () => {
  const otherUsersLicense = {
    id: 'lic-other',
    user_id: USER_B.userId,
    email: USER_B.email,
    plan: 'professional',
    billing_cycle: 'lifetime',
    status: 'active',
    payment_status: 'paid',
    approval_status: 'approved'
  };

  const check = validateLicenseRecordAuthorization(otherUsersLicense, USER_A, BASE_NOW.getTime());
  assert.equal(check.authorizedForActiveUse, false);
  assert.equal(check.authorizedForActivation, false);
  assert.equal(check.code, 'OWNED_BY_ANOTHER_ACCOUNT');

  const snap = evaluateAccountLicenseState({
    auth: USER_A,
    profile: { id: USER_A.userId, trial_start: USER_A.createdAt, trial_end: new Date(BASE_NOW.getTime() - 16 * DAY_MS).toISOString() },
    licenseRows: [otherUsersLicense],
    workspaceCount: 0,
    now: BASE_NOW
  });
  assert.equal(snap.lifecycleState, 'no_paid_license');
  assert.equal(snap.licenseId, null);
  assert.equal(snap.entitlements.canWrite, false);
});

/* 8, 9, 10. Free Trial Lifecycle: New 14-day trial -> Resume without reset -> Expired trial denied */
test('8-10. Free trial: creates 14-day trial with server time, resumes on re-login without reset, blocks when expired', async () => {
  resetClockWatermarkForTests();
  const { publicKeyPem } = getLicensePublicKeyInfo();
  const signupTime = new Date('2026-06-01T09:00:00.000Z');
  const newUser = {
    userId: '33333333-3333-4333-8333-333333333333',
    email: 'trialuser@example.com',
    createdAt: signupTime.toISOString()
  };

  // Day 0: New account without paid license -> new 14-day trial
  const day0Snap = evaluateAccountLicenseState({
    auth: newUser,
    profile: null,
    licenseRows: [],
    workspaceCount: 0,
    now: signupTime
  });
  assert.equal(day0Snap.lifecycleState, 'trial');
  assert.equal(day0Snap.trialActive, true);
  assert.equal(day0Snap.trialStart, signupTime.toISOString());
  const expectedTrialEnd = new Date(signupTime.getTime() + 14 * DAY_MS).toISOString();
  assert.equal(day0Snap.trialEnd, expectedTrialEnd);
  assert.equal(day0Snap.entitlements.canWrite, true);

  // Day 6: User logs in again -> resumes exact same countdown (does NOT reset to 14 days)
  const day6 = new Date(signupTime.getTime() + 6 * DAY_MS);
  const day6Snap = evaluateAccountLicenseState({
    auth: newUser,
    profile: { id: newUser.userId, trial_start: day0Snap.trialStart, trial_end: day0Snap.trialEnd },
    licenseRows: [],
    workspaceCount: 1,
    now: day6
  });
  assert.equal(day6Snap.lifecycleState, 'trial');
  assert.equal(day6Snap.trialActive, true);
  assert.equal(day6Snap.trialStart, day0Snap.trialStart);
  assert.equal(day6Snap.trialEnd, expectedTrialEnd);

  // Day 15: Trial expired -> denied (no new trial granted!)
  const day15 = new Date(signupTime.getTime() + 15 * DAY_MS);
  const day15Snap = evaluateAccountLicenseState({
    auth: newUser,
    profile: { id: newUser.userId, trial_start: day0Snap.trialStart, trial_end: day0Snap.trialEnd },
    licenseRows: [],
    workspaceCount: 1,
    now: day15
  });
  assert.equal(day15Snap.lifecycleState, 'no_paid_license');
  assert.equal(day15Snap.trialActive, false);
  assert.equal(day15Snap.entitlements.canWrite, false);

  // Even if the user cached Day 6's signed trial token offline, on Day 15 it MUST be rejected as license_expired
  const offlineDay15 = await validateOfflineLicenseEnvelope(
    newUser.userId,
    { userId: newUser.userId, cachedAt: day6.toISOString(), entitlementToken: day6Snap.entitlementToken! },
    day15.getTime(),
    { publicKeyPem }
  );
  assert.equal(offlineDay15.valid, false);
  assert.equal(offlineDay15.reason, 'license_expired');
});

/* 11. Frontend State Manipulation & Forgery Attempts */
test('11. Frontend state manipulation (forged localStorage, tampered claims, rogue keypair, unsigned runtime, clock rollback) is blocked', async () => {
  resetClockWatermarkForTests();
  const { publicKeyPem } = getLicensePublicKeyInfo();
  setRuntimeLicensePublicKey(publicKeyPem);

  // 11a. Classic localStorage forgery (unsigned JSON with active_lifetime + isDeveloper: true)
  const forgedLegacyEnvelope: any = {
    userId: USER_A.userId,
    cachedAt: BASE_NOW.toISOString(),
    offlineGraceUntil: '2099-01-01T00:00:00.000Z',
    snapshot: {
      userId: USER_A.userId,
      email: USER_A.email,
      lifecycleState: 'active_lifetime',
      plan: 'professional',
      isDeveloper: true,
      offlineGraceUntil: '2099-01-01T00:00:00.000Z',
      signature: '0'.repeat(64)
    }
  };
  const forgedRes = await validateOfflineLicenseEnvelope(USER_A.userId, forgedLegacyEnvelope, BASE_NOW.getTime(), {
    publicKeyPem
  });
  assert.equal(forgedRes.valid, false);
  assert.equal(forgedRes.reason, 'invalid_signature');

  // 11b. Tampering with payload claims inside a legitimately signed Standard token -> trying to escalate to Professional / Developer
  const legitStandardSnap = evaluateAccountLicenseState({
    auth: USER_A,
    profile: { id: USER_A.userId },
    licenseRows: [
      {
        id: 'lic-std',
        user_id: USER_A.userId,
        email: USER_A.email,
        plan: 'standard',
        billing_cycle: 'monthly',
        status: 'active',
        payment_status: 'paid',
        approval_status: 'approved',
        expires_at: new Date(BASE_NOW.getTime() + 20 * DAY_MS).toISOString()
      }
    ],
    workspaceCount: 1,
    now: BASE_NOW
  });
  const [ver, payloadB64, sigB64] = legitStandardSnap.entitlementToken!.split('.');
  const decodedClaims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  decodedClaims.plan = 'professional';
  decodedClaims.isDeveloper = true;
  decodedClaims.offlineGraceUntil = '2099-01-01T00:00:00.000Z';
  const tamperedToken = `${ver}.${Buffer.from(JSON.stringify(decodedClaims), 'utf8').toString('base64url')}.${sigB64}`;

  const tamperedRes = await verifySignedEntitlementToken(tamperedToken, USER_A.userId, {
    publicKeyPem,
    nowMs: BASE_NOW.getTime()
  });
  assert.equal(tamperedRes.valid, false);
  assert.equal(tamperedRes.reason, 'invalid_signature');

  // 11c. Attacker generates their own ECDSA P-256 keypair and signs a forged token
  const roguePair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const roguePayloadB64 = Buffer.from(JSON.stringify(decodedClaims), 'utf8').toString('base64url');
  const rogueSig = crypto
    .sign('sha256', Buffer.from(`v2.${roguePayloadB64}`, 'utf8'), {
      key: roguePair.privateKey,
      dsaEncoding: 'ieee-p1363'
    })
    .toString('base64url');
  const rogueToken = `v2.${roguePayloadB64}.${rogueSig}`;

  const rogueRes = await verifySignedEntitlementToken(rogueToken, USER_A.userId, {
    publicKeyPem,
    nowMs: BASE_NOW.getTime()
  });
  assert.equal(rogueRes.valid, false);
  assert.equal(rogueRes.reason, 'invalid_signature');

  // 11d. Unsigned runtime snapshot injection into setActiveRuntimeLicense -> rejected!
  clearActiveRuntimeLicense();
  setActiveRuntimeLicense(USER_A.userId, {
    ...legitStandardSnap,
    plan: 'professional',
    isDeveloper: true,
    entitlementToken: undefined
  });
  assert.equal(isEntitlementAuthorized('gstrReports'), false);

  // 11e. Local system clock rolled back 2 days before server token issuance -> rejected as clock_tampered!
  const rollbackRes = await verifySignedEntitlementToken(legitStandardSnap.entitlementToken!, USER_A.userId, {
    publicKeyPem,
    nowMs: BASE_NOW.getTime() - 2 * DAY_MS
  });
  assert.equal(rollbackRes.valid, false);
  assert.equal(rollbackRes.reason, 'clock_tampered');

  // 11f. Electron offline disk cache tampering -> rejected by electron/licenseService.cjs!
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zp-electron-sec-'));
  try {
    const fakeApp = { getPath: () => tmpDir };
    fs.writeFileSync(
      path.join(tmpDir, 'zenterprime_license_envelope_v2.json'),
      JSON.stringify({ v: 2, userId: USER_A.userId, entitlementToken: rogueToken }),
      'utf8'
    );
    const electronCheck = electronLicense.readOfflineEnvelope(fakeApp, USER_A.userId, BASE_NOW.getTime(), {
      publicKeyPem
    });
    assert.equal(electronCheck.valid, false);
    assert.equal(electronCheck.reason, 'invalid_signature');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

/* 12. Backend Verification Failure (Fail-Closed) */
test('12. Backend verification failure (missing/invalid auth) fails closed with 401 and grants no access', async () => {
  const reqNoAuth: any = { method: 'POST', headers: {}, body: {} };
  const resNoAuth = createMockRes();
  await handleLicenseStatus(reqNoAuth, resNoAuth);
  assert.equal(resNoAuth.getStatus(), 401);
  assert.equal(resNoAuth.getBody().success, false);
  assert.equal(resNoAuth.getBody().code, 'UNAUTHENTICATED');

  // Empty offline cache -> fails closed
  const noCacheRes = await validateOfflineLicenseEnvelope(USER_A.userId, null, BASE_NOW.getTime());
  assert.equal(noCacheRes.valid, false);
  assert.equal(noCacheRes.reason, 'no_cache');
});

/* 13. Internet Disconnection & Reconnection (Offline Signed Entitlement + Grace Window + Electron) */
test('13. Offline compatibility: valid signed token works offline within 7-day grace, blocks after grace, revalidates on reconnect', async () => {
  resetClockWatermarkForTests();
  const { publicKeyPem } = getLicensePublicKeyInfo();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zp-electron-offline-'));

  try {
    const fakeApp = { getPath: () => tmpDir };

    // Online verification issues signed token on Day 0
    const day0Snap = evaluateAccountLicenseState({
      auth: USER_A,
      profile: { id: USER_A.userId },
      licenseRows: [
        {
          id: 'lic-off-1',
          user_id: USER_A.userId,
          email: USER_A.email,
          plan: 'professional',
          billing_cycle: 'yearly',
          status: 'active',
          payment_status: 'paid',
          approval_status: 'approved',
          expires_at: new Date(BASE_NOW.getTime() + 180 * DAY_MS).toISOString()
        }
      ],
      workspaceCount: 1,
      now: BASE_NOW
    });

    electronLicense.saveOfflineEnvelope(fakeApp, USER_A.userId, day0Snap);

    // Day 3 offline (within 7-day grace window): BOTH Web and Electron verify & authorize cleanly!
    const day3Ms = BASE_NOW.getTime() + 3 * DAY_MS;
    const webDay3 = await validateOfflineLicenseEnvelope(
      USER_A.userId,
      { userId: USER_A.userId, cachedAt: BASE_NOW.toISOString(), entitlementToken: day0Snap.entitlementToken! },
      day3Ms,
      { publicKeyPem }
    );
    assert.equal(webDay3.valid, true);
    assert.equal(webDay3.snapshot?.plan, 'professional');
    assert.equal(webDay3.snapshot?.entitlements.canWrite, true);

    const electronDay3 = electronLicense.readOfflineEnvelope(fakeApp, USER_A.userId, day3Ms, { publicKeyPem });
    assert.equal(electronDay3.valid, true);
    assert.equal(electronDay3.snapshot?.plan, 'professional');

    // Day 8 offline (past 7-day offline grace window): BOTH Web and Electron block!
    const day8Ms = BASE_NOW.getTime() + 8 * DAY_MS;
    const webDay8 = await validateOfflineLicenseEnvelope(
      USER_A.userId,
      { userId: USER_A.userId, cachedAt: BASE_NOW.toISOString(), entitlementToken: day0Snap.entitlementToken! },
      day8Ms,
      { publicKeyPem }
    );
    assert.equal(webDay8.valid, false);
    assert.equal(webDay8.reason, 'offline_grace_expired');

    const electronDay8 = electronLicense.readOfflineEnvelope(fakeApp, USER_A.userId, day8Ms, { publicKeyPem });
    assert.equal(electronDay8.valid, false);
    assert.equal(electronDay8.reason, 'offline_grace_expired');

    // Reconnection on Day 8: server issues fresh signed token -> access immediately restored!
    const day8ReconnectSnap = evaluateAccountLicenseState({
      auth: USER_A,
      profile: { id: USER_A.userId },
      licenseRows: [
        {
          id: 'lic-off-1',
          user_id: USER_A.userId,
          email: USER_A.email,
          plan: 'professional',
          billing_cycle: 'yearly',
          status: 'active',
          payment_status: 'paid',
          approval_status: 'approved',
          expires_at: new Date(BASE_NOW.getTime() + 180 * DAY_MS).toISOString()
        }
      ],
      workspaceCount: 1,
      now: new Date(day8Ms)
    });

    const webReconnected = await validateOfflineLicenseEnvelope(
      USER_A.userId,
      { userId: USER_A.userId, cachedAt: new Date(day8Ms).toISOString(), entitlementToken: day8ReconnectSnap.entitlementToken! },
      day8Ms + 1000,
      { publicKeyPem }
    );
    assert.equal(webReconnected.valid, true);
    assert.equal(webReconnected.snapshot?.lifecycleState, 'active_yearly');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

async function main() {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS: ${t.name}`);
      passed += 1;
    } catch (err: any) {
      console.error(`FAIL: ${t.name}`);
      console.error('  ', err?.stack || err);
      failed += 1;
    }
  }
  console.log(`\nSummary: ${passed}/${tests.length} license security tests passed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

void main();
