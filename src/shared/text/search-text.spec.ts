import { foldText, matchesSearch } from './search-text';

describe('search-text (server member search)', () => {
  it('ignores Turkish letters and case, needs every word', () => {
    expect(foldText('İsmail IŞIK Şükrü')).toBe('ismail isik sukru');
    expect(matchesSearch('ismail', 'İsmail Kaya')).toBe(true);
    expect(matchesSearch('kaya ismail', 'İsmail Kaya')).toBe(true);
    expect(matchesSearch('kaya ali', 'İsmail Kaya')).toBe(false);
  });

  it('matches phones by digits', () => {
    expect(matchesSearch('0555 111 22 33', '5551112233')).toBe(true);
    expect(matchesSearch('5551112233', '555 111 22 33')).toBe(true);
    expect(matchesSearch('+90 555 111 2233', '05551112233')).toBe(true);
  });
});
