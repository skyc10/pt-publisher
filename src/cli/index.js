#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { configSummary, loadConfig } from '../core/config.js';
import { PtError } from '../core/errors.js';
import { createLogger } from '../core/logger.js';
import { readJson, resolveWorkDir } from '../core/paths.js';
import { redact } from '../core/redact.js';
import { createDownloader } from '../downloaders/index.js';
import { createPtToolsClient } from '../integrations/pt-tools.js';
import { normalizeRecognition } from '../integrations/recognize.js';
import { organizeAfterPublish } from '../app/organize.js';
import { prepareRelease } from '../app/prepare.js';
import { findLargestVideo } from '../media/mediainfo.js';
import { runMktorrent } from '../media/mktorrent.js';
import { planSite, publishSite } from '../app/site.js';
import { runDoctor } from '../doctor.js';
import { createSiteRegistry } from '../drivers/index.js';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

const HELP = `pt-publisher ${pkg.version}

用法：
  pt-publisher config check [--config <file>] [--json]
  pt-publisher sites list [--config <file>] [--profile-dir <dir>] [--json]
  pt-publisher doctor [--config <file>] [--profile-dir <dir>] [--json]
  pt-publisher plan --site <id> --torrent <path> --meta <path> [--config <file>]
  pt-publisher publish --site <id> --torrent <path> --meta <path> [--yes] [--no-seed] [--savepath <path>] [--organize]
  pt-publisher make --path <dir|file> --output <x.torrent> [--announce <url>] [--piece-length <18-25>]
  pt-publisher prepare --video <file> [--out meta.json] [--meta base.json] [--recognize]
  pt-publisher prepare --path <dir> [--out meta.json]
  pt-publisher search <keyword> [--sites a,b] [--free-only] [--limit 20]
  pt-publisher grab --site <site> --torrent-id <id> [--downloader-id <id>] [--save-path <dir>] [--yes]
  pt-publisher organize --hash <hash> [--downloader-id <id>] [--tmdb-id <id>] [--media-type tv|movie] [--yes]
  pt-publisher --version
  pt-publisher --help

说明：
  - plan 只读：策略检查 + 站点表单预检，不提交、不加种。
  - publish 默认 dry-run；必须显式 --yes 才会提交，提交后默认下载重签种并用 qB skip_checking 回种。
  - doctor 只做轻量只读检查：Node / 配置 / 凭据 / workDir / 工具链 / qB / 站点连通性。
  - 所有输出与日志都过 redact，不回显 Cookie、API Key、passkey 或 qB 密码。
`;

function parseArgs(argv) {
  const args = { _: [], profileDirs: [] };
  const valueOptions = new Set(['config', 'site', 'torrent', 'meta', 'savepath', 'downloader', 'seed-timeout', 'idempotency-key', 'path', 'output', 'announce', 'piece-length', 'video', 'out', 'sites', 'category', 'min-seeders', 'limit', 'torrent-id', 'torrent-url', 'hash', 'downloader-id', 'media-type', 'tmdb-id', 'library-id', 'save-path']);
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === '--json') args.json = true;
    else if (item === '--help' || item === '-h') args.help = true;
    else if (item === '--version' || item === '-v') args.version = true;
    else if (item === '--yes') args.yes = true;
    else if (item === '--no-seed') args.seed = false;
    else if (item === '--free-only') args['free-only'] = true;
    else if (item === '--recognize') args.recognize = true;
    else if (item === '--organize') args.organize = true;
    else if (item === '--profile-dir') {
      const value = argv[index + 1];
      if (!value) throw new PtError('--profile-dir 需要一个目录', { exitCode: 2 });
      args.profileDirs.push(value);
      index += 1;
    } else if (item.startsWith('--profile-dir=')) {
      args.profileDirs.push(item.slice('--profile-dir='.length));
    } else if (item.startsWith('--') && item.includes('=')) {
      const separator = item.indexOf('=');
      const key = item.slice(2, separator);
      const value = item.slice(separator + 1);
      if (!valueOptions.has(key)) throw new PtError(`未知选项：--${key}`, { exitCode: 2 });
      if (!value) throw new PtError(`--${key} 需要一个值`, { exitCode: 2 });
      args[key] = value;
    } else if (item.startsWith('--')) {
      const key = item.slice(2);
      if (!valueOptions.has(key)) throw new PtError(`未知选项：${item}`, { exitCode: 2 });
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new PtError(`--${key} 需要一个值`, { exitCode: 2 });
      args[key] = value;
      index += 1;
    } else if (item.startsWith('-')) {
      throw new PtError(`未知选项：${item}`, { exitCode: 2 });
    } else {
      args._.push(item);
    }
  }
  return args;
}

function writeJson(stream, value) {
  stream.write(`${JSON.stringify(value, null, 2)}\n`);
}

function makeLogger(config, stderr) {
  return createLogger({ level: config?.logging?.level ?? 'info', stream: stderr });
}

async function loadRegistry({ config, args, env, stderr }) {
  const logger = makeLogger(config, stderr);
  const registry = await createSiteRegistry({
    config,
    profileDirs: args.profileDirs,
    secretsDir: config.secretsDir,
    env,
    logger,
  });
  if (registry.errors.length) {
    throw new PtError(`profile 加载失败：\n${registry.errors.join('\n')}`, { exitCode: 2 });
  }
  return { registry, logger };
}

function requireEntry(registry, siteId) {
  const entry = registry.sites.get(siteId);
  if (!entry) {
    throw new PtError(`未知站点：${siteId}（可用：${[...registry.sites.keys()].join(', ') || '无'}）`, {
      exitCode: 2,
    });
  }
  return entry;
}

async function readMeta(file) {
  if (!file) throw new PtError('缺少 --meta <file>', { exitCode: 2 });
  return readJson(file);
}

async function configCheck({ args, stdout, cwd, env }) {
  const result = await loadConfig({ file: args.config, cwd, env });
  const summary = configSummary(result);

  if (args.json) {
    writeJson(stdout, summary);
  } else {
    stdout.write(`配置文件：${summary.file}\n`);
    stdout.write(`模式：${summary.mode}\n`);
    stdout.write(`工作目录：${summary.workDir}\n`);
    stdout.write(`站点：${summary.sites.join(', ') || '（无）'}\n`);
    stdout.write(`下载器：${summary.downloaders.join(', ') || '（无）'}\n`);
    if (summary.errors.length) {
      stdout.write(`❌ 配置校验失败（${summary.errors.length} 个错误）\n`);
      for (const error of summary.errors) stdout.write(`  - ${error}\n`);
    } else {
      stdout.write('✅ 配置校验通过\n');
    }
    for (const warning of summary.warnings) stdout.write(`⚠️  ${warning}\n`);
  }

  return summary.ok ? 0 : 2;
}

async function sitesList({ args, stdout, stderr, cwd, env }) {
  const result = await loadConfig({ file: args.config, cwd, env });
  if (result.errors.length) {
    for (const error of result.errors) stderr.write(`配置错误：${error}\n`);
    return 2;
  }

  const logger = makeLogger(result.config, stderr);
  const registry = await createSiteRegistry({
    config: result.config,
    profileDirs: args.profileDirs,
    secretsDir: result.config.secretsDir,
    env,
    logger,
  });

  if (registry.errors.length) {
    for (const error of registry.errors) stderr.write(`profile 错误：${error}\n`);
    return 2;
  }

  const rows = [...registry.sites.values()].map((entry) => ({
    id: entry.id,
    driver: entry.profile.driver,
    capabilities: entry.profile.capabilities,
    baseUrl: entry.config.baseUrl ?? entry.profile.baseUrl,
    profile: entry.profile.id,
  }));

  if (args.json) {
    writeJson(stdout, {
      ok: true,
      configFile: result.file,
      profiles: [...registry.profiles.keys()],
      sites: rows,
      warnings: registry.warnings,
    });
    return 0;
  }

  const header = ['ID', 'DRIVER', 'CAPABILITIES', 'BASEURL'];
  const widths = [
    Math.max(header[0].length, ...rows.map((row) => row.id.length)),
    Math.max(header[1].length, ...rows.map((row) => row.driver.length)),
    Math.max(header[2].length, ...rows.map((row) => row.capabilities.join(',').length)),
  ];
  const line = (cells) =>
    `${cells[0].padEnd(widths[0])}  ${cells[1].padEnd(widths[1])}  ${cells[2].padEnd(widths[2])}  ${cells[3]}`;
  stdout.write(`${line(header)}\n`);
  for (const row of rows) stdout.write(`${line([row.id, row.driver, row.capabilities.join(','), row.baseUrl])}\n`);
  for (const warning of registry.warnings) stderr.write(`警告：${warning}\n`);
  return 0;
}

async function doctorCommand({ args, stdout, stderr, cwd, env }) {
  const result = await loadConfig({ file: args.config, cwd, env });
  if (result.errors.length) {
    for (const error of result.errors) stderr.write(`配置错误：${error}\n`);
    return 2;
  }

  const logger = makeLogger(result.config, stderr);
  const report = await runDoctor({
    configResult: result,
    profileDirs: args.profileDirs,
    env,
    workDir: resolveWorkDir(result.config),
    logger,
  });

  if (args.json) {
    writeJson(stdout, report);
  } else {
    const icon = { ok: '✅', warn: '⚠️', fail: '❌' };
    const width = Math.max(...report.checks.map((check) => check.label.length));
    for (const check of report.checks) {
      stdout.write(`${icon[check.status]} ${check.label.padEnd(width)}  ${check.detail ?? ''}\n`);
    }
    stdout.write(`\n${report.ok ? '✅ 自检通过' : '❌ 自检失败'}\n`);
  }
  return report.ok ? 0 : 1;
}

async function planCommand({ args, stdout, stderr, cwd, env }) {
  if (!args.site) throw new PtError('缺少 --site <id>', { exitCode: 2 });
  if (!args.torrent) throw new PtError('缺少 --torrent <path>', { exitCode: 2 });
  const meta = await readMeta(args.meta);
  const result = await loadConfig({ file: args.config, cwd, env });
  if (result.errors.length) {
    for (const error of result.errors) stderr.write(`配置错误：${error}\n`);
    return 2;
  }
  const { registry, logger } = await loadRegistry({ config: result.config, args, env, stderr });
  const entry = requireEntry(registry, args.site);
  const out = await planSite({
    entry,
    config: result.config,
    env,
    logger,
    torrentPath: args.torrent,
    meta,
  });
  writeJson(stdout, out);
  return out.ok ? 0 : 2;
}

async function publishCommand({ args, stdout, stderr, cwd, env }) {
  if (!args.site) throw new PtError('缺少 --site <id>', { exitCode: 2 });
  if (!args.torrent) throw new PtError('缺少 --torrent <path>', { exitCode: 2 });
  const meta = await readMeta(args.meta);
  const result = await loadConfig({ file: args.config, cwd, env });
  if (result.errors.length) {
    for (const error of result.errors) stderr.write(`配置错误：${error}\n`);
    return 2;
  }
  const { registry, logger } = await loadRegistry({ config: result.config, args, env, stderr });
  const entry = requireEntry(registry, args.site);

  if (args.yes !== true) {
    const out = await planSite({
      entry,
      config: result.config,
      env,
      logger,
      torrentPath: args.torrent,
      meta,
    });
    writeJson(stdout, { ...out, dryRun: true, note: '未加 --yes，只做了 plan，没有提交' });
    return out.ok ? 3 : 2;
  }

  const seed = args.seed !== false;
  let downloader;
  if (seed) {
    const name = args.downloader ?? result.config.defaults.downloader ?? Object.keys(result.config.downloaders)[0];
    downloader = await createDownloader({
      name,
      config: result.config,
      secretsDir: result.config.secretsDir,
      env,
      logger,
    });
  }

  const seedTimeoutMs = Number(args['seed-timeout'] ?? 60_000);
  if (!Number.isFinite(seedTimeoutMs) || seedTimeoutMs <= 0) {
    throw new PtError('--seed-timeout 必须是正数', { exitCode: 2 });
  }

  const out = await publishSite({
    entry,
    config: result.config,
    env,
    logger,
    torrentPath: args.torrent,
    meta,
    dryRun: false,
    seed,
    downloader,
    savepath: args.savepath,
    seedTimeoutMs,
    idempotencyKey: args["idempotency-key"],
  });
  if (args.organize && out.ok) {
    out.organize = await organizeAfterPublish({
      config: result.config,
      hash: out.seeding?.infoHash,
      downloaderId: optionalInt(args['downloader-id'], '--downloader-id'),
      mediaType: args['media-type'],
      tmdbId: args['tmdb-id'],
      libraryId: args['library-id'],
      env,
      logger,
    });
  }
  writeJson(stdout, out);
  return out.ok ? 0 : 1;
}

async function makeCommand({ args, stdout, stderr, cwd, env }) {
  if (!args.path) throw new PtError('缺少 --path <dir|file>', { exitCode: 2 });
  if (!args.output) throw new PtError('缺少 --output <x.torrent>', { exitCode: 2 });
  const result = await loadConfig({ file: args.config, cwd, env });
  if (result.errors.length) {
    for (const error of result.errors) stderr.write(`配置错误：${error}\n`);
    return 2;
  }
  const logger = makeLogger(result.config, stderr);
  const pieceLength = args['piece-length'] === undefined ? result.config.make.pieceLength : Number(args['piece-length']);
  const out = await runMktorrent({
    path: args.path,
    output: args.output,
    announce: args.announce ?? result.config.make.announce,
    pieceLength,
    threads: result.config.make.threads,
    logger,
  });
  writeJson(stdout, out);
  return 0;
}

async function prepareCommand({ args, stdout, stderr, cwd, env }) {
  const result = await loadConfig({ file: args.config, cwd, env });
  if (result.errors.length) {
    for (const error of result.errors) stderr.write(`配置错误：${error}\n`);
    return 2;
  }
  let video = args.video;
  if (!video && args.path) video = (await findLargestVideo(args.path)).path;
  if (!video) throw new PtError('缺少 --video <file>（或 --path <dir> 自动找最大视频）', { exitCode: 2 });
  const meta = args.meta ? await readMeta(args.meta) : {};
  const logger = makeLogger(result.config, stderr);
  let recognize;
  if (args.recognize) {
    try {
      const client = await createPtToolsClient({
        config: result.config,
        secretsDir: result.config.secretsDir,
        env,
        logger,
      });
      if (!client) {
        stderr.write('警告：integrations.ptTools 未启用，--recognize 已跳过\n');
      } else {
        recognize = async ({ videoPath, meta: baseMeta }) => {
          const recognized = await client.recognizeMedia({
            title: baseMeta.title ?? basename(videoPath),
            subtitle: baseMeta.subtitle,
            imdbId: baseMeta.imdbId,
          });
          return normalizeRecognition(recognized);
        };
      }
    } catch (err) {
      stderr.write(`警告：pt-tools 不可用，--recognize 已跳过：${redact(err.message)}\n`);
    }
  }
  const out = await prepareRelease({
    videoPath: video,
    outPath: args.out,
    meta,
    config: result.config,
    env,
    logger,
    recognize,
  });
  writeJson(stdout, out);
  return 0;
}

function optionalInt(value, name) {
  if (value === undefined || value === null || value === '') return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) throw new PtError(`${name} 必须是非负整数`, { exitCode: 2 });
  return number;
}

async function getPtTools(config, env, logger) {
  const client = await createPtToolsClient({ config, secretsDir: config.secretsDir, env, logger });
  if (!client) {
    throw new PtError('integrations.ptTools 未启用或未配置（config.integrations.ptTools.enabled=true）', {
      code: 'E_PTTOOLS',
      exitCode: 2,
    });
  }
  return client;
}

async function searchCommand({ args, stdout, stderr, cwd, env }) {
  const keyword = args._[1];
  if (!keyword) throw new PtError('缺少搜索关键词', { exitCode: 2 });
  const result = await loadConfig({ file: args.config, cwd, env });
  if (result.errors.length) {
    for (const error of result.errors) stderr.write(`配置错误：${error}
`);
    return 2;
  }
  const logger = makeLogger(result.config, stderr);
  const client = await getPtTools(result.config, env, logger);
  const sites = args.sites ? String(args.sites).split(',').map((item) => item.trim()).filter(Boolean) : undefined;
  const data = await client.searchTorrents({
    keyword,
    sites,
    category: args.category,
    freeOnly: args['free-only'] === true,
    minSeeders: optionalInt(args['min-seeders'], '--min-seeders'),
    limit: optionalInt(args.limit, '--limit') ?? 20,
  });
  writeJson(stdout, { ok: true, keyword, result: data });
  return 0;
}

async function grabCommand({ args, stdout, stderr, cwd, env }) {
  if (!args.site) throw new PtError('缺少 --site <site>', { exitCode: 2 });
  if (!args['torrent-id'] && !args['torrent-url']) throw new PtError('缺少 --torrent-id 或 --torrent-url', { exitCode: 2 });
  const result = await loadConfig({ file: args.config, cwd, env });
  if (result.errors.length) {
    for (const error of result.errors) stderr.write(`配置错误：${error}
`);
    return 2;
  }
  const logger = makeLogger(result.config, stderr);
  const client = await getPtTools(result.config, env, logger);
  const downloaderId = optionalInt(args['downloader-id'], '--downloader-id') ?? client.defaultDownloaderId;
  const confirm = args.yes === true;
  const data = await client.pushTorrent({
    site: args.site,
    torrentId: args['torrent-id'],
    torrentUrl: args['torrent-url'],
    downloaderId,
    category: args.category,
    savePath: args['save-path'],
    confirm,
  });
  writeJson(stdout, { ok: true, confirm, result: data });
  return 0;
}

async function organizeCommand({ args, stdout, stderr, cwd, env }) {
  if (!args.hash) throw new PtError('缺少 --hash <hash>', { exitCode: 2 });
  const result = await loadConfig({ file: args.config, cwd, env });
  if (result.errors.length) {
    for (const error of result.errors) stderr.write(`配置错误：${error}
`);
    return 2;
  }
  const logger = makeLogger(result.config, stderr);
  const client = await getPtTools(result.config, env, logger);
  const common = {
    downloaderId: optionalInt(args['downloader-id'], '--downloader-id') ?? client.defaultDownloaderId,
    hash: args.hash,
    mediaType: args['media-type'],
    tmdbId: args['tmdb-id'],
    libraryId: args['library-id'],
  };
  const execute = args.yes === true;
  const data = execute
    ? await client.organizeMedia({ ...common, confirm: true })
    : await client.previewMediaOrganize(common);
  writeJson(stdout, { ok: true, mode: execute ? 'execute' : 'preview', result: data });
  return 0;
}

/**
 * CLI 入口。可注入 stdout/stderr/cwd/env 以便单元测试。
 * @returns {Promise<number>} 退出码
 */
export async function main(
  argv,
  { stdout = process.stdout, stderr = process.stderr, cwd = process.cwd(), env = process.env } = {},
) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    stderr.write(`错误：${redact(err.message)}\n`);
    return err.exitCode ?? 2;
  }

  const [command, subcommand] = args._;
  if (args.version || command === 'version' || command === '--version') {
    stdout.write(`${pkg.version}\n`);
    return 0;
  }
  if (!command || args.help || command === 'help') {
    stdout.write(HELP);
    return 0;
  }

  try {
    if (command === 'config' && subcommand === 'check') return await configCheck({ args, stdout, cwd, env });
    if (command === 'sites' && subcommand === 'list') return await sitesList({ args, stdout, stderr, cwd, env });
    if (command === 'doctor') return await doctorCommand({ args, stdout, stderr, cwd, env });
    if (command === 'plan') return await planCommand({ args, stdout, stderr, cwd, env });
    if (command === 'publish') return await publishCommand({ args, stdout, stderr, cwd, env });
    if (command === 'make') return await makeCommand({ args, stdout, stderr, cwd, env });
    if (command === 'search') return await searchCommand({ args, stdout, stderr, cwd, env });
    if (command === 'grab') return await grabCommand({ args, stdout, stderr, cwd, env });
    if (command === 'organize') return await organizeCommand({ args, stdout, stderr, cwd, env });
    if (command === 'prepare') return await prepareCommand({ args, stdout, stderr, cwd, env });
    throw new PtError(`未知命令：${args._.join(' ')}（用 --help 查看）`, { exitCode: 2 });
  } catch (err) {
    stderr.write(`错误：${redact(err?.message ?? String(err))}\n`);
    if (err?.debugFile) stderr.write(`错误页（已脱敏）：${err.debugFile}\n`);
    return err?.exitCode ?? 1;
  }
}
