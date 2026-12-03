/**
 * Tiny structured (JSON-lines) logger. Every line carries the service name and, where
 * available, the request id and payment id, so logs can be shipped to any log tool
 * (Datadog, ELK, CloudWatch) and filtered by payment or request.
 */
type Level = 'debug' | 'info' | 'warn' | 'error';

export function createLogger(service: string) {
  const write = (level: Level, msg: string, fields: Record<string, unknown> = {}) => {
    const line = JSON.stringify({ ts: new Date().toISOString(), level, service, msg, ...fields });
    if (level === 'error' || level === 'warn') console.error(line);
    else console.log(line);
  };
  return {
    debug: (msg: string, f?: Record<string, unknown>) => {
      if (process.env.LOG_LEVEL === 'debug') write('debug', msg, f);
    },
    info: (msg: string, f?: Record<string, unknown>) => write('info', msg, f),
    warn: (msg: string, f?: Record<string, unknown>) => write('warn', msg, f),
    error: (msg: string, f?: Record<string, unknown>) => write('error', msg, f),
  };
}
export type Logger = ReturnType<typeof createLogger>;
