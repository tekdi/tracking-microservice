# Logging

The service writes **one JSON object per line to stdout**. In Kubernetes these lines are what `kubectl logs` shows and what any log collector picks up.

## Line format

```json
{"timestamp":"2026-12-04T10:03:44.715Z","level":"info","service":"tracking-service","env":"production",
 "requestId":"3f0c…","tenantId":"ef99…","context":"api.create.assessment","user":"<userId>",
 "message":"Assessment submitted successfully: trackingId=…","error":{…},"durationMs":42}
```

| Field | Meaning |
|---|---|
| `timestamp`, `level` | ISO time; `error`, `warn`, `info` or `debug` |
| `service`, `env` | `SERVICE_NAME` (default `tracking-service`) and `NODE_ENV` |
| `requestId` | Id of the HTTP request the line belongs to. Taken from the caller's `X-Request-Id` header or generated, and returned in the `X-Request-Id` response header |
| `tenantId` | The request's `tenantid` / `x-tenant-id` header |
| `context` | Where the line comes from: an API id (`api.create.content`), `http` (access log), `http-client` (outbound call), `exception-filter`, `kafkajs` (the Kafka client library), or a Nest class name (`TypeOrmModule`, `KafkaService`) |
| `user` | The id the line is about (usually the learner's `userId`; sometimes a tracking or question-set id). Never a whole record |
| `error` | A short code (`NOT_FOUND`) or an error object: `name`, `message`, `code`, `stack`; for outbound HTTP calls also `httpMethod`, `url`, `httpStatus`, `upstreamMessage`; for database errors `dbCode` |
| other fields | Extra details for a line, e.g. `statusCode`, `durationMs`, `route`, `questionSetId` |

To follow one request, filter by `requestId`.

## What is logged

- **Every HTTP request** (`context: "http"`, `type: "access"`): method, path without query string, matched route, status, duration. 5xx at `error`, 4xx at `warn`, others at `info`; the root path and `/telemetry` at `debug`. A client disconnect before the answer is logged at `warn` with `aborted: true`.
- **Every outbound HTTP call** made with axios (`context: "http-client"`): certificate registry, AI service, middleware/content platform. Method, URL without query string, status, duration.
- **Exceptions that reach Nest** (`context: "exception-filter"`): validation errors (with their messages) and errors thrown out of handlers, with stack. The response sent to the client is unchanged.
- **Nest's own logs**: start-up, TypeORM connection errors and retries, Kafka producer messages.
- **The Kafka client's own logs** (`context: "kafkajs"`): broker connection errors, retries and warnings, with `kafkaNamespace`, `broker`, `retryCount`.
- **Business events** written by the services (assessment created, content tracked, certificate issued, AI requests, …).
- **The process exiting on an uncaught error** (`context: "process"`).

## What is never logged

Request and response bodies, query strings, headers (including `Authorization` and the AI service token), answers, and whole database records. Keys named like `authorization`, `token`, `password`, `secret`, `cookie`, `api-key` are replaced by `[REDACTED]` wherever they appear. Long strings are truncated.

## Configuration

| Variable | Default | Effect |
|---|---|---|
| `LOG_LEVEL` | `info` | `error`, `warn`, `info` or `debug` |
| `LOG_TO_FILE` | off | `true` also writes `error.log` and `combined.log` (the previous behaviour). In a container these files are lost on restart; stdout is the source of truth |
| `LOG_DIR` | current folder | Folder for the files when `LOG_TO_FILE=true` |
| `SERVICE_NAME` | `tracking-service` | Value of the `service` field |

## For developers

Inject `LoggerService` (it is global; do not add it to a module's `providers`):

```ts
this.loggerService.log('Assessment submitted.', apiId, userId);
this.loggerService.error('Failed to save score details.', error, apiId, userId); // pass the error object, not error.message
this.loggerService.warn('Duplicate assessment rejected.', apiId, userId);
this.loggerService.write('info', 'AI request accepted.', { context: apiId, user: userId, questionSetId, durationMs });
```

- `requestId` and `tenantId` are added automatically.
- Pass ids and counts, not payloads.
- Do not use `console.log`.

Code: `src/common/logger/` (logger, request context, outbound-call logging, Nest adapter, kafkajs adapter), `src/common/middleware/request-context.middleware.ts`, `src/common/filters/all-exceptions.filter.ts`.
