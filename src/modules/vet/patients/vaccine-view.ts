import { VaccineSchedule } from '../definitions/vaccine-schedules/vaccine-schedule.entity';

export type VaccineViewStatus = 'completed' | 'overdue' | 'scheduled';

export interface VaccineView {
  id: string;
  vaccineName: string;
  dueAt: string;
  doneAt: string | null;
  done: boolean;
  status: VaccineViewStatus;
}

const day = (value: string | Date) => new Date(value).toLocaleDateString('en-CA', { timeZone: 'Europe/Istanbul' });

/** A vaccine as its owner sees it (mobile app and public passport): no internal notes. */
export function vaccineView(item: VaccineSchedule, now = new Date()): VaccineView {
  const done = item.done === true;
  return {
    id: item.id,
    vaccineName: item.vaccineName || 'Aşı',
    dueAt: item.dueAt,
    doneAt: done ? (item.doneAt ?? item.dueAt) : null,
    done,
    // Due today is not late yet.
    status: done ? 'completed' : day(item.dueAt) < day(now) ? 'overdue' : 'scheduled',
  };
}
