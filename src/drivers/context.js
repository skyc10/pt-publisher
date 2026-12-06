import { request as defaultRequest } from '../core/http.js';
import { readSecret } from '../core/secrets.js';
import { mergeSiteProfile } from './profile.js';
import { stripTrailingSlash } from './util.js';

/**
 * 为一个站点构造运行上下文：baseUrl、profile、凭据、HTTP 客户端、logger。
 * 凭据只在这里读入内存，不进入日志与返回值。
 */
export async function buildSiteContext({
  siteId,
  siteConfig,
  profile,
  secretsDir,
  env = process.env,
  logger,
  request = defaultRequest,
}) {
  const merged = mergeSiteProfile(profile, siteConfig);
  const ctx = {
    siteId,
    site: siteConfig,
    profile: merged,
    baseUrl: stripTrailingSlash(merged.baseUrl),
    apiBaseUrl: stripTrailingSlash(merged.apiBaseUrl ?? merged.baseUrl),
    secretsDir,
    env,
    logger,
    request,
  };

  const auth = merged.auth ?? { type: 'none' };
  if (auth.type === 'api-key' || auth.type === 'cookie') {
    const secret = await readSecret(auth.secret, {
      secretsDir,
      env,
      warn: (message) => logger?.warn?.(message),
    });
    if (auth.type === 'api-key') ctx.apiKey = secret.value;
    if (auth.type === 'cookie') ctx.cookie = secret.value;
  }

  return ctx;
}
