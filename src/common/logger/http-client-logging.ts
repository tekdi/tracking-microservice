import axios, {
  AxiosError,
  AxiosInstance,
  InternalAxiosRequestConfig,
} from 'axios';
import { LoggerService } from './logger.service';
import { stripQuery } from './log-utils';

type TimedConfig = InternalAxiosRequestConfig & { __logStartedAt?: number };

let installed = false;

/**
 * Logs every outbound call made with the shared axios instance (certificate
 * registry, AI service, middleware / content platform): method, URL without
 * query string, status and duration. Headers (including the Bearer token) and
 * bodies are never logged.
 *
 * Interceptors only observe: the config and response are returned unchanged and
 * errors are re-thrown unchanged, so callers behave exactly as before.
 */
export function installHttpClientLogging(
  logger: LoggerService,
  instance: AxiosInstance = axios,
): void {
  if (installed && instance === axios) {
    return;
  }
  if (instance === axios) {
    installed = true;
  }

  instance.interceptors.request.use((config: TimedConfig) => {
    config.__logStartedAt = Date.now();
    return config;
  });

  instance.interceptors.response.use(
    (response) => {
      const config = response.config as TimedConfig;
      logger.write('info', 'Outbound HTTP call succeeded', {
        context: 'http-client',
        type: 'outbound',
        httpMethod: config?.method?.toUpperCase(),
        url: stripQuery(config?.url),
        statusCode: response.status,
        durationMs: config?.__logStartedAt
          ? Date.now() - config.__logStartedAt
          : undefined,
      });
      return response;
    },
    (error: AxiosError) => {
      const config = error?.config as TimedConfig | undefined;
      logger.write('error', 'Outbound HTTP call failed', {
        context: 'http-client',
        type: 'outbound',
        httpMethod: config?.method?.toUpperCase(),
        url: stripQuery(config?.url),
        statusCode: error?.response?.status,
        durationMs: config?.__logStartedAt
          ? Date.now() - config.__logStartedAt
          : undefined,
        error,
      });
      return Promise.reject(error);
    },
  );
}
