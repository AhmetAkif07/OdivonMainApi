import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { HairCustomersService, importRowProblem } from './hair-customers.service';

describe('customer spreadsheet import', () => {
  it('explains rows it cannot import', () => {
    expect(importRowProblem({ firstName: 'Ayşe', phone: '0532 123 45 67' })).toBe('');
    expect(importRowProblem({ phone: '05321234567' })).toBe('Ad boş.');
    expect(importRowProblem({ firstName: 'A', phone: '12' })).toBe('Telefon geçersiz.');
    expect(importRowProblem({ firstName: 'A', phone: '05321234567', email: 'x@' })).toBe('E-posta geçersiz.');
    expect(importRowProblem({ firstName: 'A', phone: '05321234567', birthDate: '15.05.1990' })).toContain('YYYY');
    expect(importRowProblem({ firstName: 'A', phone: '05321234567', gender: 'kadın' })).toBe('Cinsiyet geçersiz.');
  });

  it('creates valid rows, skips duplicates and bad rows, never imports consents', async () => {
    const service = Object.create(HairCustomersService.prototype) as HairCustomersService;
    const create = jest.fn()
      .mockResolvedValueOnce({ id: 'c1' })
      .mockRejectedValueOnce(new AppException(ErrorCode.DUPLICATE_PHONE, 'taken'));
    (service as unknown as { create: typeof create }).create = create;
    const result = await service.importMany([
      { firstName: 'Ayşe', lastName: 'Kaya', phone: '05321234567', tags: [' vip ', ''] },
      { firstName: 'Ali', phone: '05321234568' },
      { firstName: '', phone: '05321234569' },
    ]);
    expect(result).toEqual({
      created: 1,
      skipped: [
        { row: 1, reason: 'Bu telefonla kayıtlı müşteri var.', duplicate: true },
        { row: 2, reason: 'Ad boş.' },
      ],
    });
    const dto = create.mock.calls[0][0];
    expect(dto).toMatchObject({ firstName: 'Ayşe', lastName: 'Kaya', tags: ['vip'], source: 'walk-in' });
    expect(Object.keys(dto).some((key) => key.startsWith('consent'))).toBe(false);
  });
});
