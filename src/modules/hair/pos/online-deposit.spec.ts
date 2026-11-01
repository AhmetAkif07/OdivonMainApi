import { assertPayments } from '../shared/hair-money';
import { assertOnlineDeposit } from './hair-pos.service';

describe('online deposit payment line', () => {
  const appointment = { id: 'a', depositPaidAmount: 150 } as never;

  it('is only accepted where the caller allows it', () => {
    expect(() => assertPayments([{ method: 'onlineDeposit', amount: 150 }])).toThrow('Geçersiz ödeme yöntemi');
    expect(assertPayments([{ method: 'onlineDeposit', amount: 150 }], { allowOnlineDeposit: true })).toHaveLength(1);
  });

  it('must match the deposit paid online, once', () => {
    const line = [{ method: 'onlineDeposit' as const, amount: 150 }];
    expect(() => assertOnlineDeposit(line, appointment)).not.toThrow();
    expect(() => assertOnlineDeposit([{ method: 'onlineDeposit', amount: 100 }], appointment)).toThrow('150.00');
    expect(() => assertOnlineDeposit(line, null)).toThrow('online ödenmiş kapora yok');
    expect(() => assertOnlineDeposit(line, { id: 'a', depositPaidAmount: 150, depositUsedAt: 'x' } as never)).toThrow('daha önce');
    expect(() => assertOnlineDeposit([{ method: 'cash', amount: 10 }], null)).not.toThrow();
  });
});
