import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import { randomUUID } from 'node:crypto';
import APIResponse from '../common/utils/response';
import { HealthService } from './health.service';

/**
 * Health endpoints for Kubernetes probes and monitoring. No tenantid header needed.
 *
 *   GET /v1/tracking/health/live   liveness: the process is up and answering. Checks
 *                                   nothing external, so a database outage never
 *                                   makes Kubernetes restart the pod.
 *   GET /v1/tracking/health/ready  readiness: both databases answer. 503 takes the
 *                                   pod out of traffic until they recover.
 */
@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get('live')
  @ApiOkResponse({ description: 'The service process is running.' })
  live(@Res() response: Response) {
    return APIResponse.success(
      response,
      'api.health.live',
      { healthy: true },
      HttpStatus.OK,
      'Service is alive',
    );
  }

  @Get('ready')
  @ApiOkResponse({ description: 'Both databases are reachable.' })
  @ApiServiceUnavailableResponse({
    description: 'A database is unreachable or did not answer in time.',
  })
  async ready(@Res() response: Response) {
    const apiId = 'api.health.ready';
    const result = await this.healthService.readiness();

    if (result.healthy) {
      return APIResponse.success(
        response,
        apiId,
        result,
        HttpStatus.OK,
        'Service is ready',
      );
    }

    // Same envelope as APIResponse.error, but keeps `result` so the caller can
    // see which check failed (APIResponse.error always sends an empty result).
    return response.status(HttpStatus.SERVICE_UNAVAILABLE).json({
      id: apiId,
      ver: '1.0',
      ts: new Date().toISOString(),
      params: {
        resmsgid: randomUUID(),
        status: 'failed',
        err: 'SERVICE_UNAVAILABLE',
        errmsg: 'Service is not ready',
      },
      responseCode: HttpStatus.SERVICE_UNAVAILABLE,
      result,
    });
  }
}
