import { redact } from './redact.js';

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

/**
 * 极简结构化日志：所有输出先过 redact，默认写 stderr。
 * 不引入第三方日志库，避免给公开版增加依赖。
 */
export function createLogger({ level = 'info', stream = process.stderr, prefix = '' } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  const write = (lvl, message, meta) => {
    if (LEVELS[lvl] > threshold) return;
    let line = prefix ? `${prefix} ${message}` : String(message);
    if (meta !== undefined) {
      const rendered = typeof meta === 'string' ? meta : JSON.stringify(meta);
      line += ` ${rendered}`;
    }
    stream.write(`[${lvl}] ${redact(line)}\n`);
  };
  return {
    level,
    error: (message, meta) => write('error', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    info: (message, meta) => write('info', message, meta),
    debug: (message, meta) => write('debug', message, meta),
    child: (childPrefix) => createLogger({ level, stream, prefix: prefix ? `${prefix} ${childPrefix}` : childPrefix }),
  };
}

export function silentLogger() {
  const noop = () => {};
  return { level: 'silent', error: noop, warn: noop, info: noop, debug: noop, child: () => silentLogger() };
}
