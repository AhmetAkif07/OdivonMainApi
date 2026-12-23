import { ValidationPipe } from '@nestjs/common';
import { GymStore } from '../../shared/gym-store';
import { CreateGymBankDto, UpdateGymBankDto } from './gym-bank.dto';
import { GymBankService } from './gym-bank.service';

// Same options as the global pipe in AppModule.
const pipe = new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true });

/** What the panel's "Yeni Banka / POS" form sends. */
const PANEL_BODY = {
  bankName: 'Garanti BBVA',
  name: 'Garanti BBVA',
  code: '0062',
  branchCode: '123',
  branchName: 'Kadıköy',
  iban: 'TR620006200000012345678901',
  currency: 'TRY',
  hasPos: true,
  hasPosDevice: true,
  posCommissionRate: 1.85,
  commissionRate: 1.85,
  isDefaultPos: false,
  status: 'active',
  isActive: true,
  colorTag: 'emerald',
  icon: 'account_balance',
  notes: 'POS destek',
};

function setup() {
  const store = {
    create: jest.fn(async (_name: string, fields: object) => ({ id: 'b1', ...fields })),
    getOrThrow: jest.fn(async () => ({ id: 'b1', bankName: 'Garanti BBVA', status: 'active' })),
    update: jest.fn(async () => undefined),
  };
  return { store, service: new GymBankService(store as unknown as GymStore) };
}

describe('gym banks', () => {
  it('accepts the panel create form and stores every real field', async () => {
    const { store, service } = setup();
    const dto = await pipe.transform(PANEL_BODY, { type: 'body', metatype: CreateGymBankDto });
    await service.create(dto);
    const saved = store.create.mock.calls[0][1] as Record<string, unknown>;
    expect(saved).toMatchObject({
      bankName: 'Garanti BBVA', code: '0062', branchCode: '123', currency: 'TRY', icon: 'account_balance', notes: 'POS destek',
      hasPos: true, posCommissionRate: 1.85, status: 'active',
    });
    for (const alias of ['name', 'hasPosDevice', 'commissionRate', 'isActive']) expect(saved).not.toHaveProperty(alias);
  });

  it('accepts the panel edit form and the active/passive toggle', async () => {
    const { service } = setup();
    await expect(pipe.transform(PANEL_BODY, { type: 'body', metatype: UpdateGymBankDto })).resolves.toBeDefined();
    const dto = await pipe.transform({ status: 'inactive', isActive: false }, { type: 'body', metatype: UpdateGymBankDto });
    await expect(service.update('b1', dto)).resolves.toMatchObject({ status: 'inactive' });
  });

  it('still rejects unknown fields', async () => {
    await expect(pipe.transform({ ...PANEL_BODY, foo: 1 }, { type: 'body', metatype: CreateGymBankDto })).rejects.toThrow();
  });
});
