import { AsyncLocalStorage } from 'async_hooks';

/**
 * Per-request values that every log line written while handling the request
 * should carry. Populated by RequestContextMiddleware and read by LoggerService,
 * so existing log calls get requestId / tenantId without changing their signature.
 */
export interface RequestContextStore {
  requestId: string;
  tenantId?: string;
  method?: string;
  path?: string;
}

export const requestContext = new AsyncLocalStorage<RequestContextStore>();

export function getRequestContext(): RequestContextStore | undefined {
  return requestContext.getStore();
}
