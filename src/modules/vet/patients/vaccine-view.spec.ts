import { VaccineSchedule } from '../definitions/vaccine-schedules/vaccine-schedule.entity';
import { vaccineView } from './vaccine-view';

const now = new Date('2027-01-15T09:00:00.000Z');
const vaccine = (patch: Partial<VaccineSchedule>) =>
  ({ id: 'v1', vaccineName: 'Kuduz', dueAt: '2027-01-15T06:00:00.000Z', done: false, doneAt: null, ...patch }) as VaccineSchedule;

describe('vaccineView', () => {
  it('does not show an undone vaccine as applied', () => {
    expect(vaccineView(vaccine({}), now)).toMatchObject({ status: 'scheduled', doneAt: null });
    expect(vaccineView(vaccine({ dueAt: '2027-01-14T06:00:00.000Z' }), now).status).toBe('overdue');
  });

  it('shows when a vaccine was applied', () => {
    const doneAt = '2027-01-10T06:00:00.000Z';
    expect(vaccineView(vaccine({ done: true, doneAt }), now)).toMatchObject({ status: 'completed', doneAt });
  });
});
