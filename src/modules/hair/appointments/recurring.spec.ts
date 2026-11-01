import { HairAppointmentsService, seriesDates } from './hair-appointments.service';

describe('recurring appointments', () => {
  it('spaces the series by whole weeks', () => {
    expect(seriesDates('2026-11-03', 2, 3)).toEqual(['2026-11-03', '2026-11-17', '2026-12-01']);
  });

  it('books each date, skips conflicts, and texts only for the first', async () => {
    const service = Object.create(HairAppointmentsService.prototype) as HairAppointmentsService;
    const save = jest.fn()
      .mockResolvedValueOnce({ id: 'a1' })
      .mockRejectedValueOnce(new Error('Personel bu saatte başka bir randevuda.'))
      .mockResolvedValueOnce({ id: 'a3' });
    (service as unknown as { save: typeof save }).save = save;
    const result = await service.saveRecurring({
      customerId: 'c', branchId: 'b', staffId: 's', date: '2026-11-03', startTime: '10:00',
      services: [{ serviceId: 'x' }], everyWeeks: 1, count: 3,
    } as never);
    expect(result.created.map((a) => a.id)).toEqual(['a1', 'a3']);
    expect(result.skipped).toEqual([{ date: '2026-11-10', reason: 'Personel bu saatte başka bir randevuda.' }]);
    expect(save.mock.calls.map((call) => call[2].silent)).toEqual([false, true, true]);
    expect(new Set(save.mock.calls.map((call) => call[2].seriesId)).size).toBe(1);
  });
});
