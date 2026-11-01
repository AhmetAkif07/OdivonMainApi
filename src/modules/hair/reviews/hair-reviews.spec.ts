import { publicName, reviewSummary } from './hair-reviews.service';

describe('hair reviews', () => {
  it('shows only the first name and an initial in public', () => {
    expect(publicName('Ayşe Nur Kaya')).toBe('Ayşe Nur K.');
    expect(publicName('ali')).toBe('ali');
    expect(publicName('')).toBe('Müşteri');
  });

  it('averages submitted reviews only', () => {
    const summary = reviewSummary([
      { id: '1', status: 'submitted', rating: 5 },
      { id: '2', status: 'submitted', rating: 4 },
      { id: '3', status: 'requested', rating: null },
    ] as never[]);
    expect(summary).toEqual({ count: 2, average: 4.5, counts: [0, 0, 0, 1, 1] });
  });
});
