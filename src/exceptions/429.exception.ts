import { HttpStatus } from '@api/routes/http-status';

export class TooManyRequestsException {
  constructor(...objectError: any[]) {
    throw {
      status: HttpStatus.TOO_MANY_REQUESTS,
      error: 'Too Many Requests',
      message: objectError.length > 0 ? objectError : undefined,
    };
  }
}
