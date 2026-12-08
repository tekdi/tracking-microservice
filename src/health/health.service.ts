import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { KafkaService } from '../kafka/kafka.service';

/** A database that does not answer within this time counts as unavailable. */
export const DB_CHECK_TIMEOUT_MS = 2000;

export interface HealthCheck {
  name: string;
  healthy: boolean;
  /** false for checks that are shown for information only (Kafka). */
  affectsReadiness: boolean;
  durationMs?: number;
  error?: string;
  [key: string]: unknown;
}

export interface ReadinessResult {
  healthy: boolean;
  checks: HealthCheck[];
}

class CheckTimeoutError extends Error {
  constructor() {
    super(`No answer within ${DB_CHECK_TIMEOUT_MS} ms`);
    this.name = 'TimeoutError';
  }
}

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  /**
   * The query of a previous check that has not finished yet, per database.
   * When a database hangs, its queries never return; re-using the pending one
   * means repeated probes hold at most one pool connection per database
   * instead of one more every probe.
   */
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectDataSource('telemetryDB') private readonly telemetryDb: DataSource,
    private readonly kafkaService: KafkaService,
  ) {}

  /**
   * Ready = both databases answer `SELECT 1` within DB_CHECK_TIMEOUT_MS.
   * Kafka is reported but does not affect the result: the APIs keep working
   * without it, and every pod shares the same Kafka.
   */
  async readiness(): Promise<ReadinessResult> {
    const [main, telemetry] = await Promise.all([
      this.checkDatabase('postgres', this.db),
      this.checkDatabase('telemetry-postgres', this.telemetryDb),
    ]);
    const checks = [main, telemetry, this.checkKafka()];
    return {
      healthy: checks.every((c) => c.healthy || !c.affectsReadiness),
      checks,
    };
  }

  private async checkDatabase(
    name: string,
    dataSource: DataSource,
  ): Promise<HealthCheck> {
    const startedAt = Date.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      if (!dataSource.isInitialized) {
        throw new Error('Connection is not initialised');
      }
      let query = this.pending.get(name);
      if (!query) {
        query = dataSource.query('SELECT 1').finally(() => {
          this.pending.delete(name);
        });
        this.pending.set(name, query);
      }
      await Promise.race([
        query,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new CheckTimeoutError()),
            DB_CHECK_TIMEOUT_MS,
          );
        }),
      ]);
      return {
        name,
        healthy: true,
        affectsReadiness: true,
        durationMs: Date.now() - startedAt,
      };
    } catch (error) {
      // Details (host, driver message) go to the log only, not to the response.
      this.logger.warn(
        `Health check failed for ${name}: ${error?.message || error}`,
      );
      return {
        name,
        healthy: false,
        affectsReadiness: true,
        durationMs: Date.now() - startedAt,
        error: error instanceof CheckTimeoutError ? 'TIMEOUT' : 'UNAVAILABLE',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private checkKafka(): HealthCheck {
    const status = this.kafkaService.getHealthStatus();
    if (!status.enabled) {
      return {
        name: 'kafka',
        healthy: true,
        affectsReadiness: false,
        status: 'disabled',
      };
    }
    const lastPublishFailed = status.lastPublish?.ok === false;
    let kafkaStatus = 'connected';
    if (!status.producerConnected) {
      kafkaStatus = 'producer-not-connected';
    } else if (lastPublishFailed) {
      kafkaStatus = 'last-publish-failed';
    }
    return {
      name: 'kafka',
      healthy: status.producerConnected && !lastPublishFailed,
      affectsReadiness: false,
      status: kafkaStatus,
      producerConnected: status.producerConnected,
      lastPublish: status.lastPublish,
    };
  }
}
