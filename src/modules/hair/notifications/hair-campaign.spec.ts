import { campaignRecipients, pickAudience } from './hair-campaign.service';

describe('SMS campaign audience', () => {
  const customers = [
    { id: 'a', phone: '05321234567', consentCommercialIys: true, lastVisitDate: '2026-06-01' },
    { id: 'b', phone: '+905321234567', consentCommercialIys: true, lastVisitDate: '2026-10-30' },
    { id: 'c', phone: '05329999999', consentCommercialIys: false, lastVisitDate: '2026-01-01' },
    { id: 'd', phone: 'x', consentCommercialIys: true },
  ] as never[];

  it('only messages customers with İYS consent, once per phone', () => {
    expect(campaignRecipients(customers)).toEqual([{ to: '+905321234567', customerId: 'a' }]);
  });

  it('picks lapsed and selected customers', () => {
    const lapsed = pickAudience(customers, 'lapsed', { lapseDate: '2026-10-01' }).map((c: { id: string }) => c.id);
    expect(lapsed).toEqual(['a', 'c']);
    const selected = pickAudience(customers, 'selected', { lapseDate: '', customerIds: ['b', 'zz'] }).map((c: { id: string }) => c.id);
    expect(selected).toEqual(['b']);
  });
});
