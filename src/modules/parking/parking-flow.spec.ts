import { FakeFirestore } from '../../shared/testing/fake-firestore';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { ParkingService } from './parking.service';

function environment() {
  const db = new FakeFirestore();
  const tenant = new TenantContext();
  const service = new ParkingService({ db } as never, tenant);
  const store = { tenantId: 'tenant-a', userId: 'owner-a', role: 'owner' as const, modules: ['parking' as const], email: 'owner@example.com', branchIds: [], allBranches: true };
  return { db, tenant, service, store };
}

describe('parking MVP flow', () => {
  it('runs facility -> entry -> quote -> payment -> exit and keeps idempotency', async () => {
    const env = environment();
    await env.tenant.run(env.store, async () => {
      const facility = await env.service.createFacility({ name: 'Pilot Park', code: 'P1', capacity: 10 });
      const zone = await env.service.createZone({ facilityId: facility.id, name: 'Zemin', code: 'Z', capacity: 10, vehicleCategories: ['car'] });
      await env.service.createTariff({ facilityId: facility.id, name: 'Standart', vehicleCategories: ['car'], graceMinutes: 0, lostTicketFeeKurus: 30_000, bands: [{ fromMinute: 1, toMinute: 60, priceKurus: 5_000 }, { fromMinute: 61, toMinute: null, priceKurus: 10_000 }] });
      const shift = await env.service.openCashShift({ facilityId: facility.id, openingFloatKurus: 2_000 });
      const enteredAt = new Date(Date.now() - 90 * 60_000).toISOString();
      const entry = await env.service.createEntry({ facilityId: facility.id, zoneId: zone.id, plate: '34 ODV 2026', vehicleCategory: 'car', occurredAt: enteredAt }, 'entry-key-0001');
      const duplicate = await env.service.createEntry({ facilityId: facility.id, zoneId: zone.id, plate: '34 ODV 2026', vehicleCategory: 'car', occurredAt: enteredAt }, 'entry-key-0001');
      expect(duplicate.id).toBe(entry.id);
      const quoted = await env.service.quoteSession(entry.id, {});
      expect(quoted.quote?.totalKurus).toBe(10_000);
      await env.service.createPayment({ sessionId: entry.id, cashShiftId: shift.id, method: 'cash', amountKurus: 10_000, version: quoted.version }, 'payment-key-0001');
      const paid = (await env.service.sessions({ status: 'paid' })).items[0];
      const exited = await env.service.exitSession(entry.id, { version: paid.version }, 'exit-key-0001');
      expect(exited.status).toBe('exited');
      const dashboard = await env.service.dashboard(facility.id);
      expect(dashboard.occupied).toBe(0);
      expect(dashboard.todayRevenueKurus).toBe(10_000);
    });
  });

  it('isolates writes below the active tenant path', async () => {
    const env = environment();
    await env.tenant.run(env.store, () => env.service.createFacility({ name: 'Pilot Park', code: 'P1', capacity: 10 }));
    expect([...env.db.docs.keys()].every((path) => path.startsWith('tenants/tenant-a/'))).toBe(true);
  });

  it('reconciles an offline fail-open exit into manual review without leaking capacity', async () => {
    const env = environment();
    await env.tenant.run(env.store, async () => {
      const facility = await env.service.createFacility({ name: 'Pilot Park', code: 'P1', capacity: 2 });
      const zone = await env.service.createZone({ facilityId: facility.id, name: 'Zemin', code: 'Z', capacity: 2, vehicleCategories: ['car'] });
      const lane = await env.service.createLane({ facilityId: facility.id, zoneId: zone.id, name: 'Çıkış', direction: 'exit' });
      await env.service.createEntry({ facilityId: facility.id, zoneId: zone.id, plate: '34 ODV 2026', vehicleCategory: 'car' }, 'agent-entry-0001');
      const result = await env.service.processAgentEvent({ eventId: 'offline-exit-1', laneId: lane.id, kind: 'exit', plate: '34ODV2026', deviceTime: new Date(Date.now() - 30_000).toISOString(), raw: { decision: { reason: 'offline_exit_fail_open' } } }, lane, 'agent-exit-0001');
      expect((result as { status: string }).status).toBe('manual_review');
      expect((await env.service.dashboard(facility.id)).occupied).toBe(0);
    });
  });

  it('cancels a session and restores capacity, and reverts session status on payment refund', async () => {
    const env = environment();
    await env.tenant.run(env.store, async () => {
      const facility = await env.service.createFacility({ name: 'Pilot Park', code: 'P1', capacity: 5 });
      const zone = await env.service.createZone({ facilityId: facility.id, name: 'Zemin', code: 'Z', capacity: 5, vehicleCategories: ['car'] });
      await env.service.createTariff({ facilityId: facility.id, name: 'Standart', vehicleCategories: ['car'], graceMinutes: 0, lostTicketFeeKurus: 30_000, bands: [{ fromMinute: 1, toMinute: null, priceKurus: 5_000 }] });
      const shift = await env.service.openCashShift({ facilityId: facility.id, openingFloatKurus: 1_000 });

      const entry1 = await env.service.createEntry({ facilityId: facility.id, zoneId: zone.id, plate: '34 ABC 10', vehicleCategory: 'car' }, 'cancel-entry-001');
      const cancelled = await env.service.cancelSession(entry1.id, { reason: 'Hatalı giriş', version: entry1.version });
      expect(cancelled.status).toBe('cancelled');
      expect((await env.service.dashboard(facility.id)).occupied).toBe(0);

      const entry2 = await env.service.createEntry({ facilityId: facility.id, zoneId: zone.id, plate: '34 ABC 20', vehicleCategory: 'car', occurredAt: new Date(Date.now() - 10 * 60_000).toISOString() }, 'refund-entry-001');
      const quoted = await env.service.quoteSession(entry2.id, {});
      const payment = await env.service.createPayment({ sessionId: entry2.id, cashShiftId: shift.id, method: 'cash', amountKurus: 5_000, version: quoted.version }, 'refund-pay-001');
      const refunded = await env.service.refundPayment(payment.id, { reason: 'Yanlış tahsilat' }, 'refund-key-001');
      expect(refunded.status).toBe('refunded');
      const sessionsAfter = await env.service.sessions({ facilityId: facility.id, status: 'payment_due' });
      expect(sessionsAfter.items.some((s) => s.id === entry2.id && s.paidKurus === 0)).toBe(true);
      expect((await env.service.cashShifts({ facilityId: facility.id })).items.length).toBe(1);
      expect((await env.service.payments({ facilityId: facility.id })).items.length).toBe(1);
    });
  });

  it('supports subscription plans, subscriptions, plate rules (blocked & VIP), and daily reports', async () => {
    const env = environment();
    await env.tenant.run(env.store, async () => {
      const facility = await env.service.createFacility({ name: 'Pilot Park', code: 'P1', capacity: 10 });
      const zone = await env.service.createZone({ facilityId: facility.id, name: 'Zemin', code: 'Z', capacity: 10, vehicleCategories: ['car'] });
      await env.service.createTariff({ facilityId: facility.id, name: 'Standart', vehicleCategories: ['car'], graceMinutes: 0, lostTicketFeeKurus: 30_000, bands: [{ fromMinute: 1, toMinute: null, priceKurus: 5_000 }] });

      const plan = await env.service.createSubscriptionPlan({ facilityId: facility.id, name: 'Aylık', durationDays: 30, priceKurus: 150_000, vehicleCategories: ['car'], maxPlates: 2 });
      const sub = await env.service.createSubscription({ planId: plan.id, customerName: 'Ali Yılmaz', plates: ['34 SUB 01'], payment: { method: 'external_pos' } });
      expect(sub.state).toBe('active');
      expect(sub.totalPaidKurus).toBe(150_000);

      const lookup = await env.service.lookupPlate({ facilityId: facility.id, plate: '34 sub 01' });
      expect(lookup.subscription?.id).toBe(sub.id);

      const subEntry = await env.service.createEntry({ facilityId: facility.id, zoneId: zone.id, plate: '34 SUB 01', vehicleCategory: 'car' }, 'sub-entry-0001');
      expect(subEntry.subscriptionId).toBe(sub.id);
      const subQuote = await env.service.quoteSession(subEntry.id, {});
      expect(subQuote.quote?.totalKurus).toBe(0);
      expect(subQuote.status).toBe('paid');

      await env.service.createPlateRule({ facilityId: facility.id, plate: '34 BLK 99', kind: 'blocked', reason: 'Ödenmemiş borç' });
      await expect(env.service.createEntry({ facilityId: facility.id, zoneId: zone.id, plate: '34 BLK 99', vehicleCategory: 'car' }, 'blk-entry-0001')).rejects.toThrow();

      const report = await env.service.dailyReport({ facilityId: facility.id });
      expect(report.entries).toBe(1);
      expect(report.subscriberEntries).toBe(1);
      expect(report.revenue.subscriptionKurus).toBe(150_000);
      expect(report.hourly.length).toBe(24);
    });
  });
});
