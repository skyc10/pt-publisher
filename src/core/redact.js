/**
 * 统一脱敏：日志、错误信息、工具返回值都必须先过这里。
 *
 * 设计要点：
 * - 字符串先尝试按 JSON 解析，再按键名递归脱敏——`{"Cookie":"..."}` 这种
 *   JSON 序列化后的 headers 不会被 `Cookie:` 文本规则命中。
 * - 支持 path 型 passkey（`/announce/<key>`、`/download/<key>`），PT 站常见。
 * - 只替换疑似凭据的值，不碰普通 URL、路径、代码与 Markdown。
 */

const SECRET_KEY_RE =
  /(^|[-_])(pass(word)?|passkey|token|secret|api[-_]?key|key|cookie|set[-_]?cookie|authorization|auth|session(id)?|sid|credential(s)?|private[-_]?key)$/i;

const BEARER_RE = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const HEADER_RE = /\b(Authorization|Cookie|Set-Cookie|X-API-Key|X-Api-Key)\s*[:=]\s*[^\r\n]+/gi;
const QUERY_RE = /\b(pass(?:key|word)?|token|secret|api[-_]?key|key)\s*[=:]\s*["']?[^\s,"'&]{4,}/gi;
const ANNOUNCE_RE = /\b(announce(?:url)?)\s*[=:]\s*["']?[^\s,"']+/gi;
const PATH_PASSKEY_RE = /((?:announce|download)\/)[A-Za-z0-9._~-]{16,}/gi;
const RCAPI_RE = /\brcapi_[A-Za-z0-9_-]{8,}\b/g;

function redactString(input) {
  let out = String(input);
  out = out.replace(BEARER_RE, '$1 ***');
  out = out.replace(HEADER_RE, '$1: ***');
  out = out.replace(ANNOUNCE_RE, '$1=***');
  out = out.replace(QUERY_RE, '$1=***');
  out = out.replace(PATH_PASSKEY_RE, '$1***');
  out = out.replace(RCAPI_RE, 'rcapi_***');
  return out;
}

/** 递归按键名脱敏对象；数组逐项处理。 */
export function redactObject(value) {
  if (Array.isArray(value)) return value.map(redactObject);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = SECRET_KEY_RE.test(key) ? '***' : redactObject(item);
    }
    return out;
  }
  if (typeof value === 'string') return redactString(value);
  return value;
}

/** 对任意值脱敏：字符串走文本规则，对象走递归键名规则。 */
export function redact(value) {
  if (value == null) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const looksJson =
      (trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'));
    if (looksJson) {
      try {
        return JSON.stringify(redactObject(JSON.parse(trimmed)));
      } catch {
        // 不是合法 JSON，退回文本规则
      }
    }
    return redactString(value);
  }
  if (typeof value === 'object') return redactObject(value);
  return value;
}

/** 只判断键名是否像凭据（供日志字段白名单复用）。 */
export function isSecretKey(key) {
  return SECRET_KEY_RE.test(String(key ?? ''));
}
