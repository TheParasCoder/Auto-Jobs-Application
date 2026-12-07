// Migration 0003: application outcomes and the Auto apply switch. The rules the database itself
// keeps, whatever a caller writes.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  applicationEvents,
  applications,
  autoApplySettings,
  consentReceipts,
  type Db,
  isCheckViolation,
  isForeignKeyViolation,
  jobs,
  users,
} from '../src/index';
import { createTestDb, type TestDb, truncateAll } from '../src/testing';
import { insertApplication, insertConsentReceipt, insertJob, insertUser, rejection, T0 } from './factories';

let testDb: TestDb;
let db: Db;

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
});
afterAll(async () => {
  await testDb.close();
});
beforeEach(async () => {
  await truncateAll(db);
});

async function sentApplication(): Promise<{ userId: string; applicationId: string }> {
  const userId = await insertUser(db);
  const applicationId = await insertApplication(db, userId, await insertJob(db));
  await db
    .update(applications)
    .set({ status: 'submitted_manual', manualReportedAt: T0 })
    .where(eq(applications.id, applicationId));
  return { userId, applicationId };
}

describe('application outcomes', () => {
  it('stores an outcome with its time and an optional note on a sent application', async () => {
    const { applicationId } = await sentApplication();
    await db
      .update(applications)
      .set({ outcome: 'interview', outcomeAt: T0, outcomeNote: 'Call on Monday' })
      .where(eq(applications.id, applicationId));
    const [row] = await db.select().from(applications).where(eq(applications.id, applicationId));
    expect(row).toMatchObject({ outcome: 'interview', outcomeAt: T0, outcomeNote: 'Call on Monday' });
  });

  it('refuses an unknown outcome, an outcome without a time, a note without an outcome and a long note', async () => {
    const { applicationId } = await sentApplication();
    const set = (values: Partial<typeof applications.$inferInsert>) => () =>
      db.update(applications).set(values).where(eq(applications.id, applicationId));

    expect(isCheckViolation(await rejection(set({ outcome: 'hired' as 'offer', outcomeAt: T0 })))).toBe(true);
    expect(
      isCheckViolation(await rejection(set({ outcome: 'offer' })), 'applications_outcome_shape_ck'),
    ).toBe(true);
    expect(
      isCheckViolation(await rejection(set({ outcomeNote: 'note' })), 'applications_outcome_shape_ck'),
    ).toBe(true);
    expect(
      isCheckViolation(
        await rejection(set({ outcome: 'offer', outcomeAt: T0, outcomeNote: 'x'.repeat(501) })),
        'applications_outcome_note_ck',
      ),
    ).toBe(true);
  });

  it('refuses an outcome on an application that was never sent or applied', async () => {
    const userId = await insertUser(db);
    const applicationId = await insertApplication(db, userId, await insertJob(db));
    const error = await rejection(() =>
      db
        .update(applications)
        .set({ outcome: 'rejected', outcomeAt: T0 })
        .where(eq(applications.id, applicationId)),
    );
    expect(isCheckViolation(error, 'applications_outcome_shape_ck')).toBe(true);
  });

  it('accepts the outcome_recorded event and the application.prepare job kind', async () => {
    const { userId, applicationId } = await sentApplication();
    await db.insert(applicationEvents).values({ userId, applicationId, type: 'outcome_recorded', at: T0 });
    await db.insert(jobs).values({ kind: 'application.prepare', payload: { applicationId }, runAt: T0 });
    expect(await db.$count(applicationEvents)).toBe(1);
    expect(await db.$count(jobs)).toBe(1);
  });
});

describe('auto_apply_settings', () => {
  it('names only a consent receipt of the same user, and goes with the account', async () => {
    const owner = await insertUser(db);
    const other = await insertUser(db);
    const receipt = await insertConsentReceipt(db, owner);
    const [standing] = await db
      .insert(consentReceipts)
      .values({
        userId: owner,
        kind: 'auto_apply',
        scope: {
          kind: 'auto_apply',
          cvAssetId: '0b7f4c1e-2d3a-4b5c-8d6e-7f8091a2b3c4',
          perRunCap: 5,
          perDayCap: 10,
          expiresAt: T0.toISOString(),
          rules: {
            titles: [],
            locations: [],
            routeFilter: 'all',
            weights: { skills: 35, title: 25, location: 20, experience: 15, compensation: 5 },
          },
          answerPolicy: [],
          text: 'text',
        },
        textVersion: 'v1',
        grantedAt: T0,
      })
      .returning({ id: consentReceipts.id });
    if (standing === undefined) throw new Error('no receipt');

    const foreign = await rejection(() =>
      db.insert(autoApplySettings).values({ userId: other, enabled: true, consentReceiptId: receipt }),
    );
    expect(isForeignKeyViolation(foreign, 'auto_apply_settings_consent_receipt_id_user_id_fk')).toBe(true);

    await db
      .insert(autoApplySettings)
      .values({ userId: owner, enabled: true, consentReceiptId: standing.id, enabledAt: T0 });
    await db.insert(autoApplySettings).values({ userId: other, enabled: false });
    expect(await db.$count(autoApplySettings)).toBe(2);

    await db.delete(users).where(eq(users.id, owner));
    const left = await db.select().from(autoApplySettings);
    expect(left.map((row) => row.userId)).toEqual([other]);
  });
});
