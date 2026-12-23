import { ClinicParameters } from '../clinic/parameters/clinic-parameters.entity';
import { rangesOverlap } from '../appointments/reservation-slots';

/** Türkiye has had one fixed offset since 2016. */
const CLINIC_OFFSET = '+03:00';
const CLINIC_TIME_ZONE = 'Europe/Istanbul';
const MINUTE_MS = 60_000;

/** Owners may book up to this many days ahead. */
export const BOOKING_WINDOW_DAYS = 60;

export interface BusyRange {
  beginAt: string;
  endAt: string;
}

export interface BookingSlot {
  beginAt: string;
  endAt: string;
}

export function clinicInstant(date: string, time: string): Date {
  return new Date(`${date}T${time}:00${CLINIC_OFFSET}`);
}

export function clinicDay(value: string | Date): string {
  return new Date(value).toLocaleDateString('en-CA', { timeZone: CLINIC_TIME_ZONE });
}

export function clinicDateTimeText(value: string | Date): string {
  return new Date(value).toLocaleString('tr-TR', {
    timeZone: CLINIC_TIME_ZONE,
    day: 'numeric',
    month: 'long',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Times of one day that an owner may still ask for: inside the clinic's hours, in the future, and
 * with fewer overlapping appointments and open requests than the clinic's online booking capacity.
 */
export function freeSlots(
  date: string,
  parameters: Pick<
    ClinicParameters,
    'appointmentStart' | 'appointmentEnd' | 'appointmentInterval' | 'sessionDuration' | 'onlineBookingCapacity'
  >,
  busy: BusyRange[],
  now = new Date(),
): BookingSlot[] {
  // Clinics whose parameters were saved before this setting existed take one request per time.
  const capacity = parameters.onlineBookingCapacity ?? 1;
  const open = clinicInstant(date, parameters.appointmentStart).getTime();
  const close = clinicInstant(date, parameters.appointmentEnd).getTime();
  const step = parameters.appointmentInterval * MINUTE_MS;
  const length = parameters.sessionDuration * MINUTE_MS;
  const lastDay = clinicDay(new Date(now.getTime() + BOOKING_WINDOW_DAYS * 24 * 60 * MINUTE_MS));
  if (capacity <= 0 || !(step > 0) || !(length > 0) || Number.isNaN(open) || Number.isNaN(close) || date > lastDay) {
    return [];
  }

  const ranges = busy.map((item) => [new Date(item.beginAt), new Date(item.endAt)] as const);
  const slots: BookingSlot[] = [];
  for (let begin = open; begin + length <= close; begin += step) {
    if (begin <= now.getTime()) continue;
    const from = new Date(begin);
    const to = new Date(begin + length);
    const taken = ranges.filter(([busyFrom, busyTo]) => rangesOverlap(busyFrom, busyTo, from, to)).length;
    if (taken < capacity) slots.push({ beginAt: from.toISOString(), endAt: to.toISOString() });
  }
  return slots;
}
