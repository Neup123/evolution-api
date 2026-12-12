import type { Request } from 'express';

/** Match the registered Express collection route, never the user-controlled query string. */
export function instanceCollectionOperation(request: Pick<Request, 'baseUrl' | 'route' | 'method'>) {
  if (!/\/instance$/i.test(request.baseUrl ?? '')) return undefined;
  if (request.method === 'POST' && request.route?.path === '/create') return 'create';
  if (request.method === 'GET' && request.route?.path === '/fetchInstances') return 'fetch';
  return undefined;
}
