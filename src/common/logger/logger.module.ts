import { Global, Module, OnModuleInit } from '@nestjs/common';
import { LoggerService } from './logger.service';
import { installHttpClientLogging } from './http-client-logging';

/**
 * Provides one LoggerService to every module (it is @Global, so feature modules
 * no longer list LoggerService in their providers) and switches on logging of
 * outbound HTTP calls.
 */
@Global()
@Module({
  providers: [LoggerService],
  exports: [LoggerService],
})
export class LoggerModule implements OnModuleInit {
  constructor(private readonly logger: LoggerService) {}

  onModuleInit() {
    installHttpClientLogging(this.logger);
  }
}
