import { execFile as execFileCallback } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { request as defaultRequest } from './core/http.js';
import { expandHome } from './core/paths.js';
import { redact } from './core/redact.js';
import { readSecret } from './core/secrets.js';
import { createDownloader } from './downloaders/index.js';
import { createPtToolsClient } from './integrations/pt-tools.js';
import { createSiteRegistry, siteContext } from './drivers/index.js';

const execFileAsync = promisify(execFileCallback);
const LEVEL = { ok: 0, warn: 1, fail: 2 };

function add(checks, id, label, status, detail) {
  checks.push({
    id,
    label,
    status,
    detail: detail === undefined || detail === null ? undefined : redact(String(detail)),
  });
}

function firstLine(text) {
  return String(text ?? '').trim().split(/\r?\n/)[0].slice(0, 160);
}

export function checkNode(checks, version = process.version) {
  const major = Number(String(version).replace(/^v/, '').split('.')[0]);
  add(checks, 'node', 'Node.js', major >= 20 ? 'ok' : 'fail', `${version}（要求 >= 20）`);
}

export function checkConfig(checks, configResult) {
  if (!configResult) {
    add(checks, 'config', '配置', 'fail', '未加载配置');
    return;
  }
  if (configResult.errors?.length) {
    add(checks, 'config', '配置', 'fail', configResult.errors.join('; '));
  } else {
    add(checks, 'config', '配置', 'ok', configResult.file ?? 'ok');
  }
  for (const warning of configResult.warnings ?? []) add(checks, `config-warning-${checks.length}`, '配置警告', 'warn', warning);
}

/** 只检查凭据是否存在/可读/权限，不输出任何凭据值。 */
export async function checkSecrets(checks, { config, secretsDir, env = process.env }) {
  const items = [];
  for (const [id, site] of Object.entries(config.sites ?? {})) {
    if (site.auth && site.auth.type && site.auth.type !== 'none') {
      items.push({ key: `site-${id}`, label: `站点 ${id} 凭据`, name: site.auth.secret });
    }
  }
  for (const [id, downloader] of Object.entries(config.downloaders ?? {})) {
    items.push({ key: `downloader-${id}`, label: `下载器 ${id} 凭据`, name: downloader.secret });
  }
  if (config.imageHost?.type === 'lsky') {
    items.push({ key: 'imagehost', label: '图床凭据', name: config.imageHost.secret });
  }
  if (config.integrations?.ptTools?.enabled) {
    items.push({ key: 'pt-tools', label: 'pt-tools token', name: config.integrations.ptTools.tokenSecret });
  }

  if (!items.length) {
    add(checks, 'secrets', '凭据', 'ok', '当前配置不需要凭据');
    return;
  }

  const warnings = [];
  for (const item of items) {
    try {
      const secret = await readSecret(item.name, {
        secretsDir,
        env,
        warn: (message) => warnings.push(message),
      });
      add(checks, `secret-${item.key}`, item.label, 'ok', secret.source.startsWith('env:') ? 'env' : 'file');
    } catch (err) {
      add(checks, `secret-${item.key}`, item.label, 'fail', err.message);
    }
  }
  if (warnings.length) add(checks, 'secrets-mode', '凭据权限', 'warn', warnings.join('; '));
}

export async function checkWorkDir(checks, workDir) {
  const dir = expandHome(workDir);
  try {
    await mkdir(dir, { recursive: true });
    const probe = join(dir, `.doctor-${process.pid}.tmp`);
    await writeFile(probe, 'ok', 'utf8');
    await rm(probe, { force: true });
    add(checks, 'workDir', '工作目录', 'ok', dir);
  } catch (err) {
    add(checks, 'workDir', '工作目录', 'fail', err.message);
  }
}

const BINARIES = [
  { id: 'mktorrent', args: ['-h'] },
  { id: 'ffmpeg', args: ['-version'] },
  { id: 'ffprobe', args: ['-version'] },
  { id: 'mediainfo', args: ['--Version'] },
];

/** 只跑 `-h` / `-version`，不处理任何媒体文件。 */
export async function checkBinaries(checks, { execFile = execFileAsync, media = {} } = {}) {
  for (const spec of BINARIES) {
    const command = media[spec.id] ?? spec.id;
    try {
      const result = await execFile(command, spec.args, { timeout: 5000 });
      add(checks, `bin-${spec.id}`, spec.id, 'ok', firstLine(result.stdout || result.stderr) || command);
    } catch (err) {
      const output = `${err.stdout ?? ''}${err.stderr ?? ''}`;
      if (output.trim()) {
        // mktorrent -h 通常以非 0 退出，但有 usage 就说明已安装
        add(checks, `bin-${spec.id}`, spec.id, 'ok', firstLine(output));
      } else {
        add(checks, `bin-${spec.id}`, spec.id, 'fail', err.code === 'ENOENT' ? '未安装' : err.message);
      }
    }
  }
}

/** qB 只做 login + app/version，不添加、不删除任何种子。 */
export async function checkDownloaders(checks, { config, secretsDir, env, request, logger }) {
  const names = Object.keys(config.downloaders ?? {});
  if (!names.length) {
    add(checks, 'downloaders', '下载器', 'fail', '没有配置下载器');
    return;
  }
  for (const name of names) {
    try {
      const downloader = await createDownloader({ name, config, secretsDir, env, logger, request });
      const version = await downloader.client.version();
      add(checks, `qb-${name}`, `qB ${name}`, 'ok', version);
    } catch (err) {
      add(checks, `qb-${name}`, `qB ${name}`, 'fail', err.message);
    }
  }
}

/** pt-tools 启用时：initialize + get_downloader_stats，只读探活。 */
export async function checkPtTools(checks, { config, secretsDir, env, request, logger }) {
  const ptTools = config.integrations?.ptTools;
  if (!ptTools?.enabled) return;
  try {
    const client = await createPtToolsClient({ config, secretsDir, env, request, logger });
    await client.initialize();
    await client.getDownloaderStats({ downloaderId: ptTools.defaultDownloaderId });
    add(checks, 'pt-tools', 'pt-tools MCP', 'ok', 'initialize + get_downloader_stats OK');
  } catch (err) {
    add(checks, 'pt-tools', 'pt-tools MCP', 'fail', err.message);
  }
}

/** 站点只调用 driver.probe：一个轻量只读 GET。 */
export async function checkSites(checks, { config, profileDirs = [], secretsDir, env, request, logger }) {
  let registry;
  try {
    registry = await createSiteRegistry({ config, profileDirs, secretsDir, env, logger, request });
  } catch (err) {
    add(checks, 'sites', '站点', 'fail', err.message);
    return;
  }

  if (registry.errors.length) {
    add(checks, 'sites-profile', '站点 profile', 'fail', registry.errors.join('; '));
  }
  if (!registry.sites.size) {
    add(checks, 'sites', '站点', 'fail', '没有启用的站点');
    return;
  }

  for (const entry of registry.sites.values()) {
    try {
      const ctx = await siteContext(entry, { secretsDir, env, logger, request });
      if (typeof entry.adapter.probe !== 'function') {
        add(checks, `site-${entry.id}`, `站点 ${entry.id}`, 'warn', '该 driver 没有 probe');
        continue;
      }
      const result = await entry.adapter.probe(ctx);
      add(checks, `site-${entry.id}`, `站点 ${entry.id}`, result.ok ? 'ok' : 'fail', result.detail ?? `HTTP ${result.status}`);
    } catch (err) {
      add(checks, `site-${entry.id}`, `站点 ${entry.id}`, 'fail', err.message);
    }
  }
}

/**
 * 轻量只读自检。所有 detail 都过 redact；不输出任何 Cookie / API Key / passkey / qB 密码。
 */
export async function runDoctor({
  configResult,
  profileDirs = [],
  env = process.env,
  request = defaultRequest,
  execFile = execFileAsync,
  workDir,
  logger,
} = {}) {
  const checks = [];
  checkNode(checks);
  checkConfig(checks, configResult);

  const config = configResult?.config;
  if (config) {
    await checkSecrets(checks, { config, secretsDir: config.secretsDir, env });
    await checkWorkDir(checks, workDir ?? config.workDir);
    await checkBinaries(checks, { execFile, media: config.media });
    await checkDownloaders(checks, { config, secretsDir: config.secretsDir, env, request, logger });
    await checkSites(checks, { config, profileDirs, secretsDir: config.secretsDir, env, request, logger });
    await checkPtTools(checks, { config, secretsDir: config.secretsDir, env, request, logger });
  }

  return {
    ok: checks.every((check) => check.status !== 'fail'),
    checks,
    worst: checks.reduce((worst, check) => (LEVEL[check.status] > LEVEL[worst] ? check.status : worst), 'ok'),
  };
}
