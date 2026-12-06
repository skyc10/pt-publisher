import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { planSite, publishSite } from '../app/site.js';
import { prepareRelease } from '../app/prepare.js';
import { loadConfig } from '../core/config.js';
import { PtError } from '../core/errors.js';
import { exportLedger, loadLedgerWithStatus, recordSubmission, removeLedgerEntry } from '../core/ledger.js';
import { silentLogger } from '../core/logger.js';
import { ledgerFile, resolveWorkDir } from '../core/paths.js';
import { checkTorrentPolicy, resolveLimits } from '../core/policy.js';
import { redact } from '../core/redact.js';
import { formatSize, parseSizeText, parseTorrentFile } from '../core/torrent.js';
import { createDownloader } from '../downloaders/index.js';
import { createPtToolsClient } from '../integrations/pt-tools.js';
import { normalizeRecognition } from '../integrations/recognize.js';
import { runDoctor } from '../doctor.js';
import { createSiteRegistry, siteContext } from '../drivers/index.js';
import { runMktorrent } from '../media/mktorrent.js';

/** DSH lossless JSON：丢掉 undefined 键，NaN 变 null。 */
export function toJson(value) {
  const encoded = JSON.stringify(value);
  return encoded === undefined ? null : JSON.parse(encoded);
}

function defineJsonTool(defineTool, options) {
  return defineTool({
    ...options,
    async execute(args, exec) {
      const result = await options.execute(args, exec);
      return toJson(redact(result));
    },
  });
}

function textRender(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

const output = {
  schema: { type: 'object', additionalProperties: true },
  render: textRender,
};

const metaParam = {
  type: 'object',
  required: true,
  additionalProperties: true,
  description: '发布元数据（标题/简介/MediaInfo/截图等）。',
};

const siteParam = {
  type: 'string',
  required: true,
  description: '配置里的站点 id（config.sites 的键）。',
};

function compactPlan(out) {
  return {
    ok: out.ok,
    site: out.site,
    driver: out.driver,
    torrent: out.torrent,
    limits: out.limits,
    policy: { ok: out.policy.ok, errors: out.policy.errors },
    missing: out.plan.missing ?? [],
    warnings: out.plan.warnings ?? [],
    category: out.plan.category ?? null,
    steps: (out.plan.steps ?? []).map((step) => ({ name: step.name, method: step.method, path: step.path })),
  };
}

function compactPublish(out) {
  return {
    ok: out.ok,
    stage: out.stage,
    site: out.site,
    submitted: out.submitted
      ? {
          torrentId: out.submitted.torrentId ?? out.submitted.offerId ?? null,
          url: out.submitted.url ?? null,
        }
      : null,
    seeding: out.seeding ?? null,
    ledger: out.ledger ?? null,
    policy: out.policy ? { ok: out.policy.ok, errors: out.policy.errors } : null,
    organize: out.organize ?? null,
    warnings: out.plan?.warnings ?? [],
  };
}

/**
 * 创建 DSH 工具定义。传入真实的 defineTool 时返回 DSH Tool；测试可传 stub。
 * 所有 execute 出口统一 toJson(redact(...))，保证 lossless JSON 且不泄密。
 */
export function createTools({ defineTool, pluginConfig = {} } = {}) {
  if (typeof defineTool !== 'function') throw new PtError('createTools: 缺少 defineTool');

  async function loadRuntime() {
    const result = await loadConfig({
      file: pluginConfig.configPath,
      cwd: pluginConfig.cwd ?? process.cwd(),
      env: process.env,
    });
    if (result.errors.length) {
      throw new PtError(`配置错误：${result.errors.join('; ')}`, { code: 'E_CONFIG', exitCode: 2 });
    }
    return result;
  }

  async function loadRegistry(config) {
    const registry = await createSiteRegistry({
      config,
      profileDirs: pluginConfig.profileDirs ?? [],
      secretsDir: config.secretsDir,
      env: process.env,
      logger: silentLogger(),
    });
    if (registry.errors.length) {
      throw new PtError(`profile 错误：${registry.errors.join('; ')}`, { code: 'E_PROFILE', exitCode: 2 });
    }
    return registry;
  }

  function entryOf(registry, site) {
    const entry = registry.sites.get(site);
    if (!entry) {
      throw new PtError(`未知站点：${site}（可用：${[...registry.sites.keys()].join(', ') || '无'}）`, {
        code: 'E_SITE',
        exitCode: 2,
      });
    }
    return entry;
  }

  async function requirePtClient(config) {
    const client = await createPtToolsClient({
      config,
      secretsDir: config.secretsDir,
      env: process.env,
      logger: silentLogger(),
    });
    if (!client) {
      throw new PtError('integrations.ptTools 未启用或未配置', { code: 'E_PTTOOLS', exitCode: 2 });
    }
    return client;
  }

  const tools = [];

  tools.push(
    defineJsonTool(defineTool, {
      name: 'pt_doctor',
      description: '轻量只读自检：Node / 配置 / 凭据 / workDir / 工具链 / qB / 站点连通性。不输出任何凭据值。',
      parameters: {},
      output,
      timeoutMs: 120_000,
      isConcurrencySafe: () => true,
      async execute() {
        const result = await loadConfig({
          file: pluginConfig.configPath,
          cwd: pluginConfig.cwd ?? process.cwd(),
          env: process.env,
        });
        const report = await runDoctor({
          configResult: result,
          profileDirs: pluginConfig.profileDirs ?? [],
          env: process.env,
          workDir: resolveWorkDir(result.config ?? {}),
          logger: silentLogger(),
        });
        return { ok: report.ok, checks: report.checks };
      },
    }),
  );

  tools.push(
    defineJsonTool(defineTool, {
      name: 'pt_plan',
      description: '只读预检：limits 策略 + 站点表单 + 请求序列；不提交、不加种。',
      parameters: { site: siteParam, torrent: { type: 'string', required: true, description: '.torrent 路径' }, meta: metaParam },
      output,
      timeoutMs: 120_000,
      isConcurrencySafe: () => true,
      async execute(args) {
        const result = await loadRuntime();
        const registry = await loadRegistry(result.config);
        const entry = entryOf(registry, args.site);
        const plan = await planSite({
          entry,
          config: result.config,
          env: process.env,
          logger: silentLogger(),
          torrentPath: args.torrent,
          meta: args.meta ?? {},
        });
        return compactPlan(plan);
      },
    }),
  );

  tools.push(
    defineJsonTool(defineTool, {
      name: 'pt_submit',
      description: '单站发布：confirm=false 只做 plan；confirm=true 才 submit，并按配置下载重签种、qB skip_checking 回种。',
      parameters: {
        site: siteParam,
        torrent: { type: 'string', required: true, description: '.torrent 路径' },
        meta: metaParam,
        confirm: { type: 'boolean', description: '必须显式 true 才会提交；false 等同 pt_plan。' },
        seed: { type: 'boolean', description: '是否回种，默认 true。' },
        savepath: { type: 'string', description: '覆盖 qB savepath。' },
        idempotencyKey: { type: 'string', description: 'ReelCore 幂等键，可选。' },
        organize: { type: 'boolean', description: '回种成功后触发 pt-tools organize_media，默认 false。' },
        downloaderId: { type: 'integer', description: 'pt-tools downloader_id，可选。' },
        mediaType: { type: 'string', description: 'tv / movie，可选。' },
        tmdbId: { type: 'string', description: 'TMDB id，可选。' },
        libraryId: { type: 'string', description: '媒体库 id，可选。' },
      },
      output,
      timeoutMs: 3_600_000,
      isConcurrencySafe: () => false,
      async execute(args) {
        const result = await loadRuntime();
        const registry = await loadRegistry(result.config);
        const entry = entryOf(registry, args.site);

        if (args.confirm !== true) {
          const plan = await planSite({
            entry,
            config: result.config,
            env: process.env,
            logger: silentLogger(),
            torrentPath: args.torrent,
            meta: args.meta ?? {},
          });
          return { ...compactPlan(plan), dryRun: true };
        }

        const seed = args.seed !== false;
        let downloader;
        if (seed) {
          const name =
            result.config.defaults.downloader ?? Object.keys(result.config.downloaders)[0];
          downloader = await createDownloader({
            name,
            config: result.config,
            secretsDir: result.config.secretsDir,
            env: process.env,
            logger: silentLogger(),
          });
        }

        const published = await publishSite({
          entry,
          config: result.config,
          env: process.env,
          logger: silentLogger(),
          torrentPath: args.torrent,
          meta: args.meta ?? {},
          dryRun: false,
          seed,
          downloader,
          savepath: args.savepath,
          idempotencyKey: args.idempotencyKey,
        });
        if (args.organize && published.ok) {
          try {
            const client = await createPtToolsClient({
              config: result.config,
              secretsDir: result.config.secretsDir,
              env: process.env,
              logger: silentLogger(),
            });
            const hash = published.seeding?.infoHash;
            if (!client) {
              published.organize = { ok: false, skipped: true, error: 'integrations.ptTools 未启用' };
            } else if (!hash) {
              published.organize = { ok: false, skipped: true, error: '没有可整理的 infoHash' };
            } else {
              published.organize = {
                ok: true,
                result: await client.organizeMedia({
                  downloaderId: args.downloaderId ?? client.defaultDownloaderId,
                  hash,
                  mediaType: args.mediaType,
                  tmdbId: args.tmdbId,
                  libraryId: args.libraryId,
                  confirm: true,
                }),
              };
            }
          } catch (err) {
            published.organize = { ok: false, error: redact(err.message) };
          }
        }
        return compactPublish(published);
      },
    }),
  );

  tools.push(
    defineJsonTool(defineTool, {
      name: 'pt_make',
      description: '用 mktorrent 生成私有 v1 种子（默认 -p，piece length 自动，占位 announce 可配）。',
      parameters: {
        path: { type: 'string', required: true, description: '发布目录或文件' },
        output: { type: 'string', required: true, description: '输出 .torrent 路径' },
        announce: { type: 'string', description: '站点 announce URL；省略用 config.make.announce' },
        pieceLength: { type: 'integer', description: 'mktorrent -l（18–25）；省略自动' },
      },
      output,
      timeoutMs: 3_600_000,
      isConcurrencySafe: () => false,
      async execute(args) {
        const result = await loadRuntime();
        const made = await runMktorrent({
          path: args.path,
          output: args.output,
          announce: args.announce ?? result.config.make.announce,
          pieceLength: args.pieceLength ?? result.config.make.pieceLength,
          threads: result.config.make.threads,
        });
        return made;
      },
    }),
  );

  tools.push(
    defineJsonTool(defineTool, {
      name: 'pt_prepare',
      description: '生成 MediaInfo + 3 张截图；imageHost=none 时只返回本地 JPG 路径，lsky 时才上传外链。',
      parameters: {
        video: { type: 'string', required: true, description: '视频文件路径' },
        out: { type: 'string', description: '写入 meta.json 的路径，可选' },
        meta: { type: 'object', additionalProperties: true, description: '基础 meta，可选' },
        recognize: { type: 'boolean', description: '调用 pt-tools recognize_media 预填 meta，默认 false。' },
      },
      output,
      timeoutMs: 1_800_000,
      isConcurrencySafe: () => true,
      async execute(args) {
        const result = await loadRuntime();
        let recognize;
        let recognitionWarning;
        if (args.recognize) {
          try {
            const client = await createPtToolsClient({
              config: result.config,
              secretsDir: result.config.secretsDir,
              env: process.env,
              logger: silentLogger(),
            });
            if (!client) {
              recognitionWarning = 'integrations.ptTools 未启用，已跳过 recognize';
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
            recognitionWarning = `pt-tools 不可用：${redact(err.message)}`;
          }
        }
        const prepared = await prepareRelease({
          videoPath: args.video,
          outPath: args.out,
          meta: args.meta ?? {},
          config: result.config,
          env: process.env,
          logger: silentLogger(),
          recognize,
        });
        const lines = String(prepared.mediaInfo).split('\n');
        return {
          ok: true,
          video: prepared.video,
          imageHost: prepared.imageHost,
          mediaInfoLines: lines.length,
          mediaInfoPreview: lines.slice(0, 8).join('\n'),
          screenshots: prepared.screenshots.map((shot) => ({
            path: shot.path,
            bytes: shot.bytes,
            url: shot.url ?? null,
            local: shot.local ?? false,
          })),
          metaPath: prepared.metaPath ?? null,
          recognition: prepared.recognition ?? null,
          recognitionWarning: prepared.recognitionWarning ?? recognitionWarning ?? null,
        };
      },
    }),
  );

  tools.push(
    defineJsonTool(defineTool, {
      name: 'pt_scan',
      description: '只读检查 .torrent：大小/分片/private/limits 策略/passkey 是否存在（不返回 passkey）。',
      parameters: { torrent: { type: 'string', required: true, description: '.torrent 路径' } },
      output,
      timeoutMs: 30_000,
      isConcurrencySafe: () => true,
      async execute(args) {
        const result = await loadRuntime();
        const torrent = await parseTorrentFile(args.torrent);
        const limits = resolveLimits(result.config, {});
        const policy = checkTorrentPolicy({
          buffer: await readFile(args.torrent),
          torrent,
          limits,
        });
        const announces = [torrent.announce, ...(torrent.announceList ?? []).flat()].filter(Boolean);
        const passkeyPresent = announces.some(
          (url) => /[?&]passkey=|\/announce\/[A-Za-z0-9._~-]{16,}/i.test(url),
        );
        return {
          ok: policy.ok,
          torrent: {
            name: torrent.name,
            infoHash: torrent.infoHash,
            totalSize: torrent.totalSize,
            totalSizeText: formatSize(torrent.totalSize),
            fileCount: torrent.fileCount,
            pieceCount: torrent.pieceCount,
            privateFlag: torrent.privateFlag,
          },
          passkeyPresent,
          policy: { ok: policy.ok, errors: policy.errors },
        };
      },
    }),
  );

  tools.push(
    defineJsonTool(defineTool, {
      name: 'pt_search',
      description: '通过 pt-tools 搜索资源（只读）。',
      parameters: {
        keyword: { type: 'string', required: true, description: '搜索关键词' },
        sites: { type: 'string', description: '逗号分隔站点，可选' },
        category: { type: 'string', description: '分类，可选' },
        freeOnly: { type: 'boolean', description: '只看免费种' },
        minSeeders: { type: 'integer', description: '最小做种数' },
        limit: { type: 'integer', description: '返回条数上限，默认 20' },
      },
      output,
      timeoutMs: 60_000,
      isConcurrencySafe: () => true,
      async execute(args) {
        const result = await loadRuntime();
        const client = await requirePtClient(result.config);
        const data = await client.searchTorrents({
          keyword: args.keyword,
          sites: args.sites ? String(args.sites).split(',').map((item) => item.trim()).filter(Boolean) : undefined,
          category: args.category,
          freeOnly: args.freeOnly === true,
          minSeeders: args.minSeeders,
          limit: args.limit ?? 20,
        });
        return { ok: true, keyword: args.keyword, result: data };
      },
    }),
  );

  tools.push(
    defineJsonTool(defineTool, {
      name: 'pt_grab',
      description: '通过 pt-tools 推送下载；confirm=false 只预览，confirm=true 才执行。',
      parameters: {
        site: { type: 'string', description: '站点标识' },
        torrentId: { type: 'string', description: '站内种子 id' },
        torrentUrl: { type: 'string', description: '种子 URL（与 torrentId 二选一）' },
        downloaderId: { type: 'integer', description: 'pt-tools downloader_id' },
        category: { type: 'string', description: '下载分类' },
        savePath: { type: 'string', description: '保存路径' },
        confirm: { type: 'boolean', description: '必须显式 true 才执行' },
      },
      output,
      timeoutMs: 120_000,
      isConcurrencySafe: () => false,
      async execute(args) {
        if (!args.torrentId && !args.torrentUrl) {
          throw new PtError('pt_grab 需要 torrentId 或 torrentUrl', { code: 'E_INPUT', exitCode: 2 });
        }
        const result = await loadRuntime();
        const client = await requirePtClient(result.config);
        const confirm = args.confirm === true;
        const data = await client.pushTorrent({
          site: args.site,
          torrentId: args.torrentId,
          torrentUrl: args.torrentUrl,
          downloaderId: args.downloaderId ?? client.defaultDownloaderId,
          category: args.category,
          savePath: args.savePath,
          confirm,
        });
        return { ok: true, confirm, result: data };
      },
    }),
  );

  tools.push(
    defineJsonTool(defineTool, {
      name: 'pt_organize',
      description: '通过 pt-tools 整理入库；confirm=false 调 preview，confirm=true 调 organize。',
      parameters: {
        hash: { type: 'string', required: true, description: '种子 hash' },
        downloaderId: { type: 'integer', description: 'pt-tools downloader_id' },
        tmdbId: { type: 'string', description: 'TMDB id' },
        mediaType: { type: 'string', description: 'tv / movie' },
        libraryId: { type: 'string', description: '媒体库 id' },
        confirm: { type: 'boolean', description: '必须显式 true 才执行' },
      },
      output,
      timeoutMs: 300_000,
      isConcurrencySafe: () => false,
      async execute(args) {
        const result = await loadRuntime();
        const client = await requirePtClient(result.config);
        const common = {
          downloaderId: args.downloaderId ?? client.defaultDownloaderId,
          hash: args.hash,
          mediaType: args.mediaType,
          tmdbId: args.tmdbId,
          libraryId: args.libraryId,
        };
        const execute = args.confirm === true;
        const data = execute
          ? await client.organizeMedia({ ...common, confirm: true })
          : await client.previewMediaOrganize(common);
        return { ok: true, mode: execute ? 'execute' : 'preview', result: data };
      },
    }),
  );

  tools.push(
    defineJsonTool(defineTool, {
      name: 'pt_ledger',
      description: '本地台账：list / export / add / rm。list 最多返回最近 20 条。',
      parameters: {
        action: { type: 'string', description: 'list（默认）/ export / add / rm' },
        site: { type: 'string', description: 'add / rm 必填' },
        id: { type: 'string', description: 'add / rm 必填' },
        title: { type: 'string', description: 'add：发布名' },
        infoHash: { type: 'string', description: 'add：info_hash' },
        sourceInfoHash: { type: 'string', description: 'add：本地源 info_hash' },
        size: { type: 'string', description: 'add：字节数或 "9.77 GiB"' },
        url: { type: 'string', description: 'add：详情页 URL' },
      },
      output,
      timeoutMs: 30_000,
      isConcurrencySafe: () => false,
      async execute(args) {
        const result = await loadRuntime();
        const file = ledgerFile(resolveWorkDir(result.config));
        const action = args.action ?? 'list';
        if (action === 'list') {
          const { entries, warning } = await loadLedgerWithStatus(file);
          return { ok: true, count: entries.length, entries: entries.slice(-20), warning: warning ?? null };
        }
        if (action === 'export') {
          const out = await exportLedger(file, `${resolveWorkDir(result.config)}/exports`);
          return { ok: true, path: out.path, count: out.count, warning: out.warning ?? null };
        }
        if (action === 'add') {
          if (!args.site || !args.id) throw new PtError('pt_ledger add 需要 site 与 id', { exitCode: 2 });
          const size = args.size == null ? undefined : (Number.isFinite(Number(args.size)) ? Number(args.size) : parseSizeText(String(args.size))?.bytes);
          await recordSubmission(file, {
            site: args.site,
            torrentId: String(args.id),
            torrentName: args.title,
            releaseName: args.title,
            totalSize: Number.isFinite(size) ? size : undefined,
            infoHash: args.infoHash,
            sourceInfoHash: args.sourceInfoHash,
            url: args.url,
            backfilled: true,
          });
          return { ok: true, path: file };
        }
        if (action === 'rm') {
          if (!args.site || !args.id) throw new PtError('pt_ledger rm 需要 site 与 id', { exitCode: 2 });
          const removed = await removeLedgerEntry(file, args.site, args.id);
          return { ok: removed > 0, removed };
        }
        throw new PtError(`未知 action：${action}`, { exitCode: 2 });
      },
    }),
  );

  tools.push(
    defineJsonTool(defineTool, {
      name: 'pt_status',
      description: '查询站点种子状态（目前 ReelCore 支持；返回精简字段）。',
      parameters: {
        site: siteParam,
        id: { type: 'string', required: true, description: '站内种子 id' },
      },
      output,
      timeoutMs: 60_000,
      isConcurrencySafe: () => true,
      async execute(args) {
        const result = await loadRuntime();
        const registry = await loadRegistry(result.config);
        const entry = entryOf(registry, args.site);
        if (typeof entry.adapter.status !== 'function') {
          return { ok: false, site: args.site, error: '该站点 driver 不支持 status' };
        }
        const ctx = await siteContext(entry, {
          secretsDir: result.config.secretsDir,
          env: process.env,
          logger: silentLogger(),
        });
        const status = await entry.adapter.status(args.id, ctx);
        return { ok: true, site: args.site, id: args.id, status: status.status, body: status.body };
      },
    }),
  );

  return tools;
}
