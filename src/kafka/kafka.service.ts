import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, Producer, Admin } from 'kafkajs';

@Injectable()
export class KafkaService implements OnModuleInit, OnModuleDestroy {
  private readonly kafka: Kafka;
  private producer: Producer;
  private admin: Admin;
  private readonly logger = new Logger(KafkaService.name);
  private isKafkaEnabled: boolean; // Flag to check if Kafka is enabled

  // Read-only status for the health check (GET /health/ready). Only recorded here;
  // nothing in the publish flow depends on these values.
  private producerConnected = false;
  private lastPublish?: { ok: boolean; at: string; error?: string };

  constructor(private configService: ConfigService) {
    // Retrieve Kafka config from the configuration
    this.isKafkaEnabled = this.configService.get<boolean>(
      'kafkaEnabled',
      false,
    ); // Default to true if not specified
    const brokers = this.configService
      .get<string>('KAFKA_BROKERS', 'localhost:9092')
      .split(',');
    const clientId = this.configService.get<string>(
      'KAFKA_CLIENT_ID',
      'tracking-service',
    );

    // Initialize Kafka client if enabled
    if (this.isKafkaEnabled) {
      this.kafka = new Kafka({
        clientId,
        brokers,
        retry: {
          initialRetryTime: 100,
          retries: 8, // You can configure retries here
        },
      });

      this.producer = this.kafka.producer();
      this.producer.on(this.producer.events.CONNECT, () => {
        this.producerConnected = true;
      });
      this.producer.on(this.producer.events.DISCONNECT, () => {
        this.producerConnected = false;
      });
      this.admin = this.kafka.admin();
    }
  }

  async onModuleInit() {
    if (this.isKafkaEnabled) {
      try {
        await this.connectAdmin();
        await this.ensureTopicExists();
        await this.connectProducer();
        this.logger.log('Kafka producer initialized successfully');
      } catch (error) {
        this.logger.error('Failed to initialize Kafka producer', error);
      }
    } else {
      this.logger.log('Kafka is disabled. Skipping producer initialization.');
    }
  }

  async onModuleDestroy() {
    if (this.isKafkaEnabled) {
      await this.disconnectProducer();
      await this.disconnectAdmin();
    }
  }

  private async connectAdmin() {
    try {
      await this.admin.connect();
      this.logger.log('Kafka admin connected');
    } catch (error) {
      this.logger.error(
        `Failed to connect Kafka admin: ${error.message}`,
        error.stack,
      );
      throw error;
    }
  }

  private async disconnectAdmin() {
    try {
      await this.admin.disconnect();
      this.logger.log('Kafka admin disconnected');
    } catch (error) {
      this.logger.error(
        `Failed to disconnect Kafka admin: ${error.message}`,
        error.stack,
      );
    }
  }

  private async ensureTopicExists(): Promise<void> {
    try {
      const topicName = this.configService.get<string>('KAFKA_TOPIC', 'user-topic');
      
      // Check if topic exists
      const existingTopics = await this.admin.listTopics();
      
      if (!existingTopics.includes(topicName)) {
        // Create topic if it doesn't exist
        await this.admin.createTopics({
          topics: [
            {
              topic: topicName,
              numPartitions: 1,
              replicationFactor: 1,
            },
          ],
        });
        this.logger.log(`Topic '${topicName}' created successfully`);
      } else {
        this.logger.log(`Topic '${topicName}' already exists`);
      }
    } catch (error) {
      this.logger.error(
        `Failed to ensure topic exists: ${error.message}`,
        error.stack,
      );
      throw error;
    }
  }

  private async connectProducer() {
    try {
      await this.producer.connect();
      this.logger.log('Kafka producer connected');
    } catch (error) {
      this.logger.error(
        `Failed to connect Kafka producer: ${error.message}`,
        error.stack,
      );
      throw error; // Throwing error to indicate connection failure
    }
  }

  private async disconnectProducer() {
    try {
      await this.producer.disconnect();
      this.logger.log('Kafka producer disconnected');
    } catch (error) {
      this.logger.error(
        `Failed to disconnect Kafka producer: ${error.message}`,
        error.stack,
      );
    }
  }

  /**
   * Publish a message to a Kafka topic
   *
   * @param topic - The Kafka topic to publish to
   * @param message - The message payload to publish
   * @param key - Optional message key for partitioning
   * @returns A promise that resolves when the message is sent
   */
  async publishMessage(
    topic: string,
    message: any,
    key?: string,
  ): Promise<void> {
    if (!this.isKafkaEnabled) {
      this.logger.warn('Kafka is disabled. Skipping message publish.');
      return; // Do nothing if Kafka is disabled
    }

    try {
      const payload = {
        topic,
        messages: [
          {
            key: key || undefined,
            value:
              typeof message === 'string' ? message : JSON.stringify(message),
          },
        ],
      };

      await this.producer.send(payload);
      this.lastPublish = { ok: true, at: new Date().toISOString() };
      this.logger.debug(`Message published to topic: ${topic}`);
    } catch (error) {
      this.lastPublish = {
        ok: false,
        at: new Date().toISOString(),
        error: error?.name || 'Error',
      };
      this.logger.error(
        `Failed to publish message to topic ${topic}: ${error.message}`,
        error.stack,
      );
      throw error;
    }
  }

  /**
   * Kafka status for the health check. Informational: Kafka never makes the
   * service "not ready", because the APIs keep working without it.
   *
   * - producerConnected: false when the producer never connected (e.g. Kafka was
   *   down at start-up; the producer does not reconnect by itself).
   * - lastPublish: result of the most recent publish. kafkajs does not report a
   *   broker that goes away after connecting, so a failed publish is how that shows.
   */
  getHealthStatus(): {
    enabled: boolean;
    producerConnected: boolean;
    lastPublish?: { ok: boolean; at: string; error?: string };
  } {
    return {
      enabled: Boolean(this.isKafkaEnabled),
      producerConnected: this.producerConnected,
      lastPublish: this.lastPublish,
    };
  }

  async publishTrackingEvent(
    eventType: 'created' | 'updated' | 'deleted',
    trackingData: any,
    assessmentTrackingId: string,
  ): Promise<boolean> {
    if (!this.isKafkaEnabled) {
      this.logger.warn('Kafka is disabled. Skipping tracking event publish.');
      return false; // Do nothing if Kafka is disabled
    }

    const topic = this.configService.get<string>(
      'KAFKA_TOPIC',
      'assessment-topic',
    );
    let fullEventType = '';
    switch (eventType) {
      case 'created':
        fullEventType = 'ASSESSMENT_CREATED';
        break;
      case 'updated':
        fullEventType = 'ASSESSMENT_UPDATED';
        break;
      case 'deleted':
        fullEventType = 'ASSESSMENT_DELETED';
        break;
      default:
        fullEventType = 'UNKNOWN_EVENT';
        break;
    }

    const payload = {
      eventType: fullEventType,
      timestamp: new Date().toISOString(),
      assessmentTrackingId,
      data: trackingData,
    };

    await this.publishMessage(topic, payload, assessmentTrackingId);
    this.logger.log(
      `Tracking ${fullEventType} event published for tracking ${assessmentTrackingId}`,
    );
    return true;
  }
  async publishUserCourseEvent(
    eventType: 'course_created' | 'course_updated',
    data,
    courseId: string,
  ): Promise<void> {
    if (!this.isKafkaEnabled) {
      this.logger.warn('Kafka is disabled. Skipping tracking event publish.');
      return; // Do nothing if Kafka is disabled
    }

    const topic = this.configService.get<string>('KAFKA_TOPIC', 'user-topic');
    let fullEventType = '';
    switch (eventType) {
      case 'course_created':
        fullEventType = 'COURSE_ENROLLMENT_CREATED';
        break;
      case 'course_updated':
        fullEventType = 'COURSE_STATUS_UPDATED';
        break;
      default:
        fullEventType = 'UNKNOWN_EVENT';
        break;
    }

    const payload = {
      eventType: fullEventType,
      timestamp: new Date().toISOString(),
      data: data,
    };

    await this.publishMessage(topic, payload, courseId);
    this.logger.log(
      `Tracking ${fullEventType} event published for tracking ${courseId}`,
    );
  }

  async publishContentTrackingEvent(
    eventType: 'created' | 'updated' | 'deleted',
    trackingData: any,
    contentTrackingId: string,
  ): Promise<void> {
    if (!this.isKafkaEnabled) {
      this.logger.warn('Kafka is disabled. Skipping content tracking event publish.');
      return; // Do nothing if Kafka is disabled
    }

    const topic = this.configService.get<string>(
      'KAFKA_TOPIC',
      'content-topic',
    );
    let fullEventType = '';
    switch (eventType) {
      case 'created':
        fullEventType = 'CONTENT_TRACKING_CREATED';
        break;
      case 'updated':
        fullEventType = 'CONTENT_TRACKING_UPDATED';
        break;
      case 'deleted':
        fullEventType = 'CONTENT_TRACKING_DELETED';
        break;
      default:
        fullEventType = 'UNKNOWN_EVENT';
        break;
    }

    const payload = {
      eventType: fullEventType,
      timestamp: new Date().toISOString(),
      contentTrackingId,
      data: trackingData,
    };

    await this.publishMessage(topic, payload, contentTrackingId);
    this.logger.log(
      `Content tracking ${fullEventType} event published for tracking ${contentTrackingId}`,
    );
  }
}
