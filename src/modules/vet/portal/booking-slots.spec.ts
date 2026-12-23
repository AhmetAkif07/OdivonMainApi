import { freeSlots } from './booking-slots';

const parameters = {
  appointmentStart: '09:00',
  appointmentEnd: '10:00',
  appointmentInterval: 30,
  sessionDuration: 30,
  onlineBookingCapacity: 1,
};
const now = new Date('2027-01-14T08:00:00.000Z');
const begins = (...args: Parameters<typeof freeSlots>) => freeSlots(...args).map((slot) => slot.beginAt);

describe('freeSlots', () => {
  it('lists the clinic hours in Türkiye time', () => {
    expect(freeSlots('2027-01-15', parameters, [], now)).toEqual([
      { beginAt: '2027-01-15T06:00:00.000Z', endAt: '2027-01-15T06:30:00.000Z' },
      { beginAt: '2027-01-15T06:30:00.000Z', endAt: '2027-01-15T07:00:00.000Z' },
    ]);
  });

  it('hides taken times until the capacity is used up', () => {
    const busy = [{ beginAt: '2027-01-15T06:15:00.000Z', endAt: '2027-01-15T06:30:00.000Z' }];
    expect(begins('2027-01-15', parameters, busy, now)).toEqual(['2027-01-15T06:30:00.000Z']);
    expect(begins('2027-01-15', { ...parameters, onlineBookingCapacity: 2 }, busy, now)).toHaveLength(2);
  });

  it('offers nothing in the past, too far ahead, or when online booking is off', () => {
    expect(begins('2027-01-15', parameters, [], new Date('2027-01-15T06:10:00.000Z'))).toEqual(['2027-01-15T06:30:00.000Z']);
    expect(begins('2027-06-15', parameters, [], now)).toEqual([]);
    expect(begins('2027-01-15', { ...parameters, onlineBookingCapacity: 0 }, [], now)).toEqual([]);
  });

  it('takes one request per time for clinics saved before the setting existed', () => {
    const { onlineBookingCapacity: _capacity, ...old } = parameters;
    expect(begins('2027-01-15', old, [], now)).toHaveLength(2);
  });
});
