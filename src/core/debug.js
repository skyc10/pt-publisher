import { join } from 'node:path';
import { atomicWrite } from './paths.js';
import { redact } from './redact.js';

/**
 * 把站点错误页脱敏后写到 workDir/debug/。
 * 绝不写进程 CWD；内容先过 redact，避免 Cookie / passkey 落盘。
 */
export async function saveDebugPage({ workDir, siteId, html, label = 'error' }) {
  if (!workDir) return undefined;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
  const safeSite = String(siteId ?? 'site').replace(/[^A-Za-z0-9._-]/g, '_');
  const file = join(workDir, 'debug', `${safeSite}-${label}-${stamp}.html`);
  await atomicWrite(file, redact(String(html ?? '')));
  return file;
}
