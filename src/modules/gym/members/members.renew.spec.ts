import { MembersService } from './members.service';
import { GymMember } from './member.entity';

describe('MembersService.renew books the payment in the ledger', () => {
  function setup(member: Partial<GymMember> = {}) {
    let current = { uid: 'm1', membershipEndsAt: null, notes: null, walletBalance: 5000, ...member } as GymMember;
    const repo = {
      getByIdOrThrow: jest.fn(async () => current),
      save: jest.fn(async (value: GymMember) => (current = value)),
    };
    const commerce = {
      adjustWallet: jest.fn(async (dto: { amount: number }) => {
        current = { ...current, walletBalance: Number(current.walletBalance) - dto.amount };
      }),
      recordMembershipIncome: jest.fn(async () => ({})),
    };
    const moduleRef = { get: jest.fn(() => commerce) };
    const service = new MembersService(repo as never, { syncMemberSafely: jest.fn() } as never, moduleRef as never);
    return { service, repo, commerce };
  }

  it('writes membership income with the chosen payment method', async () => {
    const { service, commerce } = setup();
    const result = await service.renew('m1', { packageName: 'Aylık', durationDays: 30, price: 1250, paymentMethod: 'card' });
    expect(result).toMatchObject({ membershipStatus: 'active', packageLabel: 'Aylık', packagePrice: 1250 });
    expect(commerce.adjustWallet).not.toHaveBeenCalled();
    expect(commerce.recordMembershipIncome).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'm1', amount: 1250, paymentMethod: 'card' }),
    );
  });

  it('defaults to cash', async () => {
    const { service, commerce } = setup();
    await service.renew('m1', { packageName: 'Aylık', durationDays: 30, price: 1000 });
    expect(commerce.recordMembershipIncome).toHaveBeenCalledWith(expect.objectContaining({ paymentMethod: 'cash' }));
  });

  it('debits the wallet first and keeps the new balance', async () => {
    const { service, commerce } = setup();
    const result = await service.renew('m1', { packageName: 'Aylık', durationDays: 30, price: 1200, paymentMethod: 'wallet' });
    expect(commerce.adjustWallet).toHaveBeenCalledWith(expect.objectContaining({ walletType: 'debit', amount: 1200 }));
    expect(result.walletBalance).toBe(3800);
    expect(commerce.recordMembershipIncome).toHaveBeenCalledWith(expect.objectContaining({ paymentMethod: 'wallet' }));
  });

  it('does not extend the membership when the wallet debit fails', async () => {
    const { service, repo, commerce } = setup();
    commerce.adjustWallet.mockRejectedValueOnce(new Error('Insufficient wallet balance'));
    await expect(
      service.renew('m1', { packageName: 'Aylık', durationDays: 30, price: 9000, paymentMethod: 'wallet' }),
    ).rejects.toThrow('Insufficient');
    expect(repo.save).not.toHaveBeenCalled();
    expect(commerce.recordMembershipIncome).not.toHaveBeenCalled();
  });

  it('books nothing for a free renewal or when accounting is turned off', async () => {
    const { service, commerce } = setup();
    await service.renew('m1', { packageName: 'Hediye', durationDays: 7, price: 0 });
    await service.renew('m1', { packageName: 'Aylık', durationDays: 30, price: 1000, recordAccounting: false });
    expect(commerce.recordMembershipIncome).not.toHaveBeenCalled();
    expect(commerce.adjustWallet).not.toHaveBeenCalled();
  });
});
