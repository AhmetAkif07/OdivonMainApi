import { ArgumentsHost, Logger } from '@nestjs/common';
import { GlobalExceptionFilter } from './global-exception.filter';

function host() {
  const json = jest.fn();
  const response = { status: jest.fn().mockReturnValue({ json }) };
  const request = { method: 'GET', originalUrl: '/api/v1/gym/members', header: () => undefined };
  const args = {
    switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
  } as unknown as ArgumentsHost;
  return { args, response, json };
}

describe('GlobalExceptionFilter', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('logs unexpected errors to platformErrorLogs', () => {
    const record = jest.fn().mockResolvedValue(undefined);
    const { args, response } = host();
    new GlobalExceptionFilter({ record } as never).catch(new Error('boom'), args);
    expect(response.status).toHaveBeenCalledWith(500);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ code: 'INTERNAL_ERROR', message: 'boom' }));
  });

  it('answers 503 for an exhausted Firestore quota without writing an error log', () => {
    const record = jest.fn().mockResolvedValue(undefined);
    const filter = new GlobalExceptionFilter({ record } as never);
    for (const error of [
      Object.assign(new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.'), { code: 8 }),
      new Error('Quota exceeded for quota metric'),
    ]) {
      const { args, response, json } = host();
      filter.catch(error, args);
      expect(response.status).toHaveBeenCalledWith(503);
      expect(json.mock.calls[0][0].error.message).toContain('Firestore kotası doldu');
    }
    expect(record).not.toHaveBeenCalled();
  });
});
