# Health checks

Two endpoints, for Kubernetes probes and monitoring. No `tenantid` header is needed.

| Endpoint | Question | Checks | Answer |
|---|---|---|---|
| `GET /v1/tracking/health/live` | Is the process alive and answering? | Nothing external | Always `200` |
| `GET /v1/tracking/health/ready` | Can this pod serve requests now? | `SELECT 1` on both databases (main and telemetry), 2 s limit each | `200` if both answer, `503` otherwise |

`GET /v1/tracking/` ("Hello World!") is unchanged. It does not check anything and stays `200` when the database is down, so do not use it as a health check.

## Why two endpoints

- **Liveness** failing makes Kubernetes **restart** the pod. It checks no dependency on purpose: restarting does not fix a database outage, and every restart costs 22-35 s of start-up.
- **Readiness** failing makes Kubernetes **stop sending traffic** to the pod, without restarting it. When the database is back, the endpoint answers `200` and the pod gets traffic again; the service reconnects by itself.

## Response

```json
{
  "id": "api.health.ready", "ver": "1.0", "ts": "…",
  "params": { "status": "failed", "err": "SERVICE_UNAVAILABLE", "errmsg": "Service is not ready", "resmsgid": "…" },
  "responseCode": 503,
  "result": {
    "healthy": false,
    "checks": [
      { "name": "postgres",           "healthy": true,  "affectsReadiness": true, "durationMs": 2 },
      { "name": "telemetry-postgres", "healthy": false, "affectsReadiness": true, "durationMs": 2001, "error": "TIMEOUT" },
      { "name": "kafka", "healthy": true, "affectsReadiness": false, "status": "connected", "producerConnected": true,
        "lastPublish": { "ok": true, "at": "…" } }
    ]
  }
}
```

- Database `error`: `TIMEOUT` (no answer within 2 s, e.g. network problem) or `UNAVAILABLE` (connection refused, not initialised, query failed). Host names and driver messages are written to the service log only, not to the response.
- If a database hangs, the next probes reuse the query that is still waiting instead of starting another one, so health checks hold at most one connection per database.

## Kafka: shown, never decides readiness

The APIs keep working when Kafka is down, and every pod uses the same Kafka. If Kafka decided readiness, a Kafka outage would take the whole API offline. So the `kafka` check is information only (`affectsReadiness: false`).

| `status` | Meaning | Action |
|---|---|---|
| `connected` | Producer connected; last publish (if any) succeeded | None |
| `last-publish-failed` | The most recent event could not be published (broker unreachable). Clears on the next successful publish | Check Kafka |
| `producer-not-connected` | The producer never connected, usually because Kafka was down when the pod started. **The service does not reconnect by itself: events are lost until the pod is restarted**, even after Kafka is back | Restart the pod once Kafka is reachable |
| `disabled` | `KAFKA_ENABLED` is false | None |

kafkajs does not report a broker that disappears after connecting, so that case shows only after a publish has failed (`last-publish-failed`).

## Kubernetes probes (`manifest/tracking-service.yaml`)

| Probe | Path | Every | Timeout | Fails after | Effect |
|---|---|---|---|---|---|
| `startupProbe` | `/health/live` | 5 s | 3 s | 30 (150 s) | Gives start-up time (database and Kafka retries) before liveness applies |
| `livenessProbe` | `/health/live` | 10 s | 3 s | 3 | Restart if the process stops answering |
| `readinessProbe` | `/health/ready` | 10 s | 5 s | 3 (back after 1 success) | Out of traffic while a database is unreachable |

These apply to QA and prod (deployed with `kubectl apply` of this manifest). The dev server is deployed with a Dockerfile and `deploy.sh` kept outside this repository, so they do not apply there.

## Known behaviour this does not change

- Enrolment and certificate issue wait for the Kafka publish: with Kafka unreachable they take 35-60 s to answer.
- The Kafka producer does not reconnect if Kafka was down at start-up.
- The database connections have no connect timeout, so API requests (not the health check) hang while the database hangs.

Code: `src/health/`, `KafkaService.getHealthStatus()` in `src/kafka/kafka.service.ts`.
