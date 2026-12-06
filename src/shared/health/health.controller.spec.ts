import { HealthController, READY_CACHE_MS } from './health.controller';

function setup() {
  const listCollections = jest.fn().mockResolvedValue([]);
  const controller = new HealthController({ db: { listCollections } } as never);
  return { controller, listCollections };
}

describe('HealthController', () => {
  afterEach(() => jest.restoreAllMocks());

  it('answers liveness without touching Firestore', () => {
    const { controller, listCollections } = setup();
    expect(controller.health()).toEqual({ status: 'ok' });
    expect(listCollections).not.toHaveBeenCalled();
  });

  it('checks Firestore readiness once per cache window', async () => {
    const { controller, listCollections } = setup();
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    await Promise.all([controller.readiness(), controller.readiness()]);
    await controller.readiness();
    expect(listCollections).toHaveBeenCalledTimes(1);
    now.mockReturnValue(1_000 + READY_CACHE_MS);
    await controller.readiness();
    expect(listCollections).toHaveBeenCalledTimes(2);
  });

  it('does not cache a failed check', async () => {
    const { controller, listCollections } = setup();
    listCollections.mockRejectedValueOnce(new Error('PERMISSION_DENIED'));
    await expect(controller.readiness()).rejects.toThrow('PERMISSION_DENIED');
    await expect(controller.readiness()).resolves.toEqual({ status: 'ok' });
    expect(listCollections).toHaveBeenCalledTimes(2);
  });
});
