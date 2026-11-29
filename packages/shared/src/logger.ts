import { AsyncLocalStorage } from "node:async_hooks";
import pino, { type DestinationStream, type Logger as PinoLogger, type LoggerOptions } from "pino";

export type LogLevel = "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";

export type Logger = PinoLogger;

/**
 * Redaction paths applied to every structured log entry (SECURITY L-03).
 * Covers top-level keys, nested object keys, and Fastify request/response headers.
 */
export const REDACT_PATHS: readonly string[] = [
  "authorization",
  "*.authorization",
  "*.*.authorization",
  "req.headers.authorization",
  "headers.authorization",
  "cookie",
  "*.cookie",
  "*.*.cookie",
  "set-cookie",
  "*.set-cookie",
  "req.headers.cookie",
  "headers.cookie",
  "token",
  "*.token",
  "*.*.token",
  "privateKey",
  "*.privateKey",
  "*.*.privateKey",
  "secret",
  "*.secret",
  "*.*.secret",
  "password",
  "*.password",
  "*.*.password",
  "apiKey",
  "*.apiKey",
  "*.*.apiKey",
];

export interface LogContext {
  requestId?: string | undefined;
  deliveryId?: string | undefined;
  runId?: string | undefined;
  repo?: string | undefined;
  prNumber?: number | undefined;
  [key: string]: unknown;
}

export interface CreateLoggerOptions {
  level?: LogLevel | undefined;
  pretty?: boolean | undefined;
  destination?: DestinationStream | undefined;
  base?: Record<string, unknown> | undefined;
}

/**
 * Creates a configured pino logger with mandatory secret redaction and ISO timestamps.
 */
export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const pinoOptions: LoggerOptions = {
    level: options.level ?? "info",
    redact: {
      paths: [...REDACT_PATHS],
      censor: "[REDACTED]",
    },
    mixin() {
      return getLogContext() ?? {};
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  };

  if (options.base !== undefined) {
    pinoOptions.base = options.base;
  }

  if (options.pretty === true && options.destination === undefined) {
    pinoOptions.transport = {
      target: "pino-pretty",
      options: {
        colorize: true,
        translateTime: "SYS:standard",
      },
    };
  }

  return options.destination !== undefined
    ? pino(pinoOptions, options.destination)
    : pino(pinoOptions);
}

/**
 * Creates a child logger enriched with correlation identifiers.
 */
export function createChildLogger(logger: Logger, context: LogContext): Logger {
  const bindings: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(context)) {
    if (value !== undefined) {
      bindings[key] = value;
    }
  }
  return logger.child(bindings);
}

const logContextStorage = new AsyncLocalStorage<LogContext>();

/**
 * Runs `fn` within an AsyncLocalStorage log correlation context, merging with any outer context.
 */
export function runWithLogContext<T>(context: LogContext, fn: () => T): T {
  const parent = logContextStorage.getStore();
  const merged: LogContext = { ...parent };
  for (const [key, value] of Object.entries(context)) {
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  return logContextStorage.run(merged, fn);
}

/**
 * Returns the active AsyncLocalStorage log correlation context, if any.
 */
export function getLogContext(): LogContext | undefined {
  return logContextStorage.getStore();
}

/**
 * Enriches `logger` with the active AsyncLocalStorage log correlation context if present.
 */
export function withLogContext(logger: Logger): Logger {
  const context = getLogContext();
  return context !== undefined ? createChildLogger(logger, context) : logger;
}
