import { AppException } from '../../../shared/errors/app.exception';
import { applyMatrix, GYM_MATRIX_RESOURCES } from './gym-roles.service';

describe('gym role matrix', () => {
  it('replaces matrix actions and keeps permissions outside the matrix', () => {
    const next = applyMatrix(
      { members: ['view', 'create', 'export'], users: ['view'], shop: ['view'] },
      { members: ['view'], shop: [], accessControl: ['view', 'create'] },
    );
    expect(next.members?.sort()).toEqual(['export', 'view']);
    expect(next.users).toEqual(['view']);
    expect(next.shop).toBeUndefined();
    expect(next.accessControl?.sort()).toEqual(['create', 'view']);
  });

  it('leaves resources the request does not name untouched', () => {
    expect(applyMatrix({ workouts: ['view', 'update'] }, { members: ['view'] }).workouts).toEqual(['view', 'update']);
  });

  it('refuses resources outside the gym matrix and unknown actions', () => {
    expect(() => applyMatrix({}, { roles: ['update'] })).toThrow(AppException);
    expect(() => applyMatrix({}, { users: ['update'] })).toThrow(AppException);
    expect(() => applyMatrix({}, { members: ['refund'] })).toThrow(AppException);
    expect(() => applyMatrix({}, { members: 'view' as unknown as string[] })).toThrow(AppException);
  });

  it('offers the gym resources and reports, never users or roles', () => {
    const keys = GYM_MATRIX_RESOURCES.map((resource) => resource.key as string);
    expect(keys).toEqual(expect.arrayContaining(['members', 'accessControl', 'reports']));
    expect(keys).not.toContain('users');
    expect(keys).not.toContain('roles');
  });
});
