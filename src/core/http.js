import { HttpError } from './errors.js';
import { redact } from './redact.js';

export const DEFAULT_USER_AGENT = 'pt-publisher/0.1';
const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_RETRIES = 2;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 最小 HTTP 客户端。
 *
 * 安全约束：**非幂等方法默认不自动重试**。POST/PUT/PATCH 一旦超时或 5xx，
 * 服务端可能已经写入，重试会造成重复发种。需要重试时必须显式传 `retryOnPost: true`。
 */
export async function request(
  url,
  {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = DEFAULT_TIMEOUT,
    retries = DEFAULT_RETRIES,
    retryOnPost = false,
    userAgent = DEFAULT_USER_AGENT,
    logger,
  } = {},
) {
  const verb = String(method).toUpperCase();
  const idempotent = ['GET', 'HEAD', 'OPTIONS', 'DELETE'].includes(verb);
  const maxAttempts = (idempotent || retryOnPost) ? Math.max(0, Number(retries) || 0) + 1 : 1;
  let lastError;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        method: verb,
        headers: { 'User-Agent': userAgent, ...headers },
        body,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'follow',
      });
      const bytes = Buffer.from(await response.arrayBuffer());
      const text = bytes.toString('utf8');
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }

      if ((response.status === 429 || response.status >= 500) && attempt < maxAttempts - 1) {
        lastError = new HttpError(`HTTP ${response.status} ${redact(url)}`, {
          status: response.status,
          body: redact(text.slice(0, 800)),
          url,
        });
        logger?.warn?.(`HTTP ${response.status}，重试 ${attempt + 1}/${maxAttempts - 1}：${redact(url)}`);
        await sleep(500 * (attempt + 1));
        continue;
      }

      return {
        status: response.status,
        headers: response.headers,
        text,
        bytes,
        json,
        url,
        finalUrl: response.url,
      };
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts - 1) {
        await sleep(500 * (attempt + 1));
        continue;
      }
    }
  }

  if (lastError instanceof HttpError) throw lastError;
  throw new HttpError(`请求失败：${redact(url)}（${lastError?.message ?? 'unknown'}）`, {
    url,
    cause: lastError,
  });
}

/** 要求 2xx，否则抛 HttpError（body 已脱敏）。 */
export async function requestOk(url, options = {}) {
  const response = await request(url, options);
  if (response.status < 200 || response.status >= 300) {
    throw new HttpError(`HTTP ${response.status} ${redact(url)}`, {
      status: response.status,
      body: redact(response.text.slice(0, 800)),
      url,
    });
  }
  return response;
}
