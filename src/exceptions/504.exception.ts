import { HttpStatus } from '@api/routes/http-status';

export class GatewayTimeoutException {
  constructor(...objectError: any[]) {
    throw {
      status: HttpStatus.GATEWAY_TIMEOUT,
      error: 'Gateway Timeout',
      message: objectError.length > 0 ? objectError : undefined,
    };
  }
}
