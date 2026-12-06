import { DrivingSchoolService } from './driving-school.service';

describe('DrivingSchoolService tenant isolation', () => {
  it('builds every collection below the current tenant path', async () => {
    const paths: string[] = [];
    const docPaths: string[] = [];
    const firebase = {
      db: {
        collection: (path: string) => {
          paths.push(path);
          return {
            limit: () => ({ get: async () => ({ docs: [] }) }),
            doc: (id: string) => {
              docPaths.push(`${path}/${id}`);
              return { get: async () => ({ exists: false, data: () => undefined }) };
            },
          };
        },
      },
    };
    let tenantId = 'tenant-a';
    const tenant = {
      getTenantId: () => tenantId,
      getUserId: () => 'user-1',
      getStore: () => ({ tenantId, userId: 'user-1', email: 'owner@example.com', modules: ['drivingschool'] }),
    };
    const service = new DrivingSchoolService(firebase as never, tenant as never);

    await service.students({});
    await service.terms({});
    await service.exams({});
    await service.accounts({});
    await service.transactions({});
    await service.getSettings();

    tenantId = 'tenant-b';
    await service.students({});
    await service.terms({});
    await service.exams({});
    await service.accounts({});
    await service.transactions({});
    await service.getSettings();

    expect(paths).toEqual([
      'tenants/tenant-a/drivingSchoolStudents',
      'tenants/tenant-a/drivingSchoolTerms',
      'tenants/tenant-a/drivingSchoolExams',
      'tenants/tenant-a/drivingSchoolAccounts',
      'tenants/tenant-a/drivingSchoolTransactions',
      'tenants/tenant-a/drivingSchoolSettings',
      'tenants/tenant-b/drivingSchoolStudents',
      'tenants/tenant-b/drivingSchoolTerms',
      'tenants/tenant-b/drivingSchoolExams',
      'tenants/tenant-b/drivingSchoolAccounts',
      'tenants/tenant-b/drivingSchoolTransactions',
      'tenants/tenant-b/drivingSchoolSettings',
    ]);
    expect(docPaths).toEqual([
      'tenants/tenant-a/drivingSchoolSettings/default',
      'tenants/tenant-b/drivingSchoolSettings/default',
    ]);
  });
});
