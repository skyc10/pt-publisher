import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { SecretError } from './errors.js';
import { assertSafeName, expandHome } from './paths.js';

/** 环境变量名：PT_SECRET_QB_DEFAULT */
export function envNameForSecret(name) {
  return `PT_SECRET_${String(name).toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
}

/**
 * 读取一个逻辑凭据。优先级：环境变量 > secretsDir 下的文件。
 * 名称只允许字母数字 . _ -，防止 `../` 读到目录外。
 */
export async function readSecret(name, { secretsDir, env = process.env, required = true, warn = () => {} } = {}) {
  const safeName = assertSafeName(name, 'secret');
  const envKey = envNameForSecret(safeName);
  if (env[envKey] !== undefined) {
    const value = String(env[envKey]).trim();
    if (!value) throw new SecretError(`环境变量 ${envKey} 为空`);
    return { value, source: `env:${envKey}` };
  }

  if (!secretsDir) {
    if (required) throw new SecretError(`缺少 secretsDir，无法读取凭据 ${safeName}`);
    return undefined;
  }

  const file = join(expandHome(secretsDir), safeName);
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      if (required) {
        throw new SecretError(
          `缺少凭据文件：${file}\n请写入单行值，或设置环境变量 ${envKey}`,
          { file, envKey },
        );
      }
      return undefined;
    }
    throw new SecretError(`凭据文件不可读：${file}（${err.code ?? err.message}）`, { file });
  }

  const value = text.trim();
  if (!value) throw new SecretError(`凭据文件为空：${file}`, { file });

  if (process.platform !== 'win32') {
    try {
      const info = await stat(file);
      if ((info.mode & 0o077) !== 0) {
        warn(`凭据文件权限过宽：${file}（建议 chmod 600）`);
      }
    } catch {
      // 权限检查失败不影响读取
    }
  }

  return { value, source: `file:${file}` };
}

/** 解析 `KEY=VALUE` 形式的凭据文件；没有等号行时返回 undefined。 */
export function parseKeyValueSecret(text) {
  const kv = {};
  let found = false;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(trimmed);
    if (!match) continue;
    kv[match[1]] = match[2];
    found = true;
  }
  return found ? kv : undefined;
}

/** qB 凭据既支持单行密码，也支持 `QB_USER=... / QB_PASS=...`。 */
export function qbCredentials(secretText, username) {
  const text = String(secretText ?? '').trim();
  const kv = parseKeyValueSecret(text) ?? {};
  return {
    username: username || kv.QB_USER || 'admin',
    password: kv.QB_PASS ?? text,
  };
}
