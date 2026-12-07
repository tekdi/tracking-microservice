import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { ValidationPipe, BadRequestException } from '@nestjs/common';
import { json, urlencoded } from 'express';
import { LoggerService } from './common/logger/logger.service';
import { NestLoggerAdapter } from './common/logger/nest-logger.adapter';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';

const logger = new LoggerService();

// Record crashes before Node exits. 'uncaughtExceptionMonitor' only observes:
// it does not change Node's default behaviour (the process still exits), and it
// also fires for unhandled promise rejections.
process.on('uncaughtExceptionMonitor', (error, origin) => {
  logger.write('error', 'Process is exiting after an uncaught error', {
    context: 'process',
    origin,
    error,
  });
});

async function bootstrap() {
  // The JSON logger is attached from the start (not buffered), so start-up
  // problems such as database connection retries are visible while they happen.
  const app = await NestFactory.create(AppModule, {
    logger: new NestLoggerAdapter(logger),
  });
  app.useGlobalFilters(
    new AllExceptionsFilter(app.get(HttpAdapterHost).httpAdapter),
  );
  app.setGlobalPrefix('v1/tracking');

  // Enable the global validation pipe
  app.useGlobalPipes(
    new ValidationPipe({
      exceptionFactory: (errors) => {
        // Custom exception factory to handle validation errors
        const messages = errors.map(
          (error) =>
            `${error.property} - ${Object.values(error.constraints).join(', ')}`,
        );
        return new BadRequestException(messages);
      },
    }),
  );

  const options = new DocumentBuilder()
    .setTitle('Tracking Assessment API Collection')
    .setDescription('APIs of Tracking Assessment.')
    .setVersion('1.0')
    .addApiKey(
      { type: 'apiKey', name: 'Authorization', in: 'header' },
      'access-token',
    )
    .build();

  const document = SwaggerModule.createDocument(app, options);
  SwaggerModule.setup('api-docs', app, document);
  app.enableCors();
  await app.listen(3000, () => {
    logger.write('info', 'Server is running on port 3000', {
      context: 'bootstrap',
      port: 3000,
      logLevel: process.env.LOG_LEVEL || 'info',
    });
    app.use(json({ limit: '30mb' }));
    app.use(urlencoded({ extended: true, limit: '30mb' }));
  });
}
bootstrap();
