#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { loadConfig, configSummary } from '../core/config.js';
import { PtError } from '../core/errors.js';
import { createLogger } from '../core/logger.js';
import { redact } from '../core/redact.js';
import { createSiteRegistry } from '../drivers/index.js';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

const HELP = `pt-publisher ${pkg.version}

用法：
  pt-publisher config check [--config <file>] [--json]
  pt-publisher sites list [--config <file>] [--profile-dir <dir>] [--json]
  pt-publisher --version
  pt-publisher --help

当前版本（v0.1）包含：
  - 配置加载/校验（--config > PT_PUBLISHER_CONFIG > ./pt-publisher.config.json > ~/.config/pt-publisher/config.json）
  - secrets 读取（文件 0600 或 PT_SECRET_* 环境变量）
  - 站点 driver/profile 抽象（reelcore / nexusphp / nexusphp-offer）
  - 安全核心：脱敏、POST 默认不重试、路径守卫、bencode 深度限制

下一步（P0 未完）：doctor / plan / publish / qBittorrent 回种 / DSH 插件壳。
`;

function parseArgs(argv) {
  const args = { _: [], profileDirs: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === '--json') args.json = true;
    else if (item === '--help' || item === '-h') args.help = true;
    else if (item === '--version' || item === '-v') args.version = true;
    else if (item === '--config' || item === '-c') {
      const value = argv[index + 1];
      if (!value) throw new PtError('--config 需要一个路径', { exitCode: 2 });
      args.config = value;
      index += 1;
    } else if (item.startsWith('--config=')) args.config = item.slice('--config='.length);
    else if (item === '--profile-dir') {
      const value = argv[index + 1];
      if (!value) throw new PtError('--profile-dir 需要一个目录', { exitCode: 2 });
      args.profileDirs.push(value);
      index += 1;
    } else if (item.startsWith('--profile-dir=')) args.profileDirs.push(item.slice('--profile-dir='.length));
    else if (item.startsWith('-')) throw new PtError(`未知选项：${item}`, { exitCode: 2 });
    else args._.push(item);
  }
  return args;
}

function writeJson(stream, value) {
  stream.write(`${JSON.stringify(value, null, 2)}\n`);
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

  const logger = createLogger({ level: 'error', stream: stderr });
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
  for (const row of rows) {
    stdout.write(`${line([row.id, row.driver, row.capabilities.join(','), row.baseUrl])}\n`);
  }
  for (const warning of registry.warnings) stderr.write(`警告：${warning}\n`);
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
    throw new PtError(`未知命令：${args._.join(' ')}（用 --help 查看）`, { exitCode: 2 });
  } catch (err) {
    stderr.write(`错误：${redact(err?.message ?? String(err))}\n`);
    return err?.exitCode ?? 1;
  }
}
