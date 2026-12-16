import { appointmentEvents, feedHash } from './hair-calendar.service';
import { buildIcs, foldLine, icsDate, icsText } from './ics';

describe('calendar feed', () => {
  const rows = [
    { id: 'a1', status: 'confirmed', staffId: 's1', customerName: 'Ayşe', branchId: 'b1', startAt: '2026-11-02T11:00:00.000Z', endAt: '2026-11-02T12:00:00.000Z', services: [{ serviceName: 'Kesim', staffId: 's1' }, { serviceName: 'Boya', staffId: 's2' }] },
    { id: 'a2', status: 'cancelled', staffId: 's1', startAt: '2026-11-03T11:00:00.000Z', endAt: '2026-11-03T12:00:00.000Z' },
    { id: 'a3', status: 'pending', staffId: 's2', customerName: 'Can', startAt: '2026-11-04T09:00:00.000Z', endAt: '2026-11-04T10:00:00.000Z', services: [{ serviceName: 'Fön', staffId: 's1' }] },
    { id: 'a4', status: 'confirmed', staffId: 's3', startAt: '2026-11-04T09:00:00.000Z', endAt: '2026-11-04T10:00:00.000Z' },
  ];

  it('lists the staff member\'s own open appointments with their services', () => {
    const events = appointmentEvents(rows as never, 's1', new Map([['b1', 'Merkez']]));
    expect(events.map((e) => e.uid)).toEqual(['a1@hair.odivon.com', 'a3@hair.odivon.com']);
    expect(events[0].summary).toBe('Ayşe · Kesim');
    expect(events[0].location).toBe('Merkez');
    expect(events[1].tentative).toBe(true);
  });

  it('writes a valid iCalendar body', () => {
    const body = buildIcs('Ali · Randevular', appointmentEvents(rows as never, 's1', new Map()), new Date('2026-11-01T00:00:00Z'));
    expect(body.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(body.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(body).toContain('DTSTART:20261102T110000Z');
    expect(body).toContain('STATUS:TENTATIVE');
    expect(body.match(/BEGIN:VEVENT/g)?.length).toBe(2);
  });

  it('escapes and folds text', () => {
    expect(icsText('a,b;c\nd')).toBe('a\\,b\\;c\\nd');
    expect(icsDate('2026-01-05T08:30:00.000Z')).toBe('20260105T083000Z');
    const folded = foldLine('SUMMARY:' + 'ş'.repeat(60));
    for (const line of folded.split('\r\n')) expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75);
    expect(folded.split('\r\n').slice(1).every((l) => l.startsWith(' '))).toBe(true);
  });

  it('hashes tokens', () => {
    expect(feedHash('abc')).toHaveLength(64);
  });
});
