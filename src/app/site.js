import { readFile } from 'node:fs/promises';
import { PtError } from '../core/errors.js';
import { recordSubmission } from '../core/ledger.js';
import { ledgerFile, resolveWorkDir } from '../core/paths.js';
import { checkTorrentPolicy, resolveLimits } from '../core/policy.js';
import { redact } from '../core/redact.js';
import { parseTorrentBuffer } from '../core/torrent.js';
import { siteContext } from '../drivers/index.js';

function torrentSummary(torrent) {
  return {
    name: torrent.name,
    infoHash: torrent.infoHash,
    totalSize: torrent.totalSize,
    fileCount: torrent.fileCount,
    pieceCount: torrent.pieceCount,
    privateFlag: torrent.privateFlag,
  };
}

/** 读种子、套 limits、建站点上下文；plan 与 publish 共用。 */
export async function prepareSite({ entry, config, env = process.env, logger, request, torrentPath }) {
  const buffer = await readFile(torrentPath);
  const torrent = parseTorrentBuffer(buffer);
  const limits = resolveLimits(config, entry.profile);
  const policy = checkTorrentPolicy({ buffer, torrent, limits });
  const ctx = await siteContext(entry, {
    secretsDir: config.secretsDir,
    env,
    logger,
    request,
  });
  ctx.workDir = resolveWorkDir(config);
  return { buffer, torrent, limits, policy, ctx };
}

/** 只读预检：策略 + 站点 plan；不提交、不加种。 */
export async function planSite({ entry, config, env, logger, request, torrentPath, meta }) {
  const prepared = await prepareSite({ entry, config, env, logger, request, torrentPath });
  const base = {
    site: entry.id,
    driver: entry.profile.driver,
    torrent: torrentSummary(prepared.torrent),
    limits: prepared.limits,
    policy: prepared.policy,
  };
  if (!prepared.policy.ok) {
    return { ok: false, ...base, plan: { missing: prepared.policy.errors, steps: [] } };
  }
  const plan = await entry.adapter.plan({ torrentPath, meta }, prepared.ctx);
  const missing = plan.missing ?? [];
  return { ok: missing.length === 0, ...base, plan: { ...plan, missing } };
}

/**
 * 单机发布：策略检查 → 站点 plan → submit → 下载重签种 → qB skip_checking 回种。
 * dryRun=true 时只返回 plan，不提交、不加种。
 */
export async function publishSite({
  entry,
  config,
  env,
  logger,
  request,
  torrentPath,
  meta,
  dryRun = true,
  seed = true,
  downloader,
  savepath,
  seedTimeoutMs = 60_000,
  idempotencyKey,
}) {
  if (!dryRun && seed && !downloader) {
    throw new PtError('seed=true 但未提供 downloader（先创建下载器，或传 --no-seed）', {
      code: 'E_DOWNLOADER',
      exitCode: 2,
    });
  }

  const prepared = await prepareSite({ entry, config, env, logger, request, torrentPath });
  const base = {
    site: entry.id,
    driver: entry.profile.driver,
    torrent: torrentSummary(prepared.torrent),
    limits: prepared.limits,
    policy: prepared.policy,
  };

  if (!prepared.policy.ok) {
    return { ok: false, stage: 'plan', ...base, plan: { missing: prepared.policy.errors, steps: [] } };
  }

  const plan = await entry.adapter.plan({ torrentPath, meta }, prepared.ctx);
  const missing = plan.missing ?? [];
  if (missing.length) {
    return { ok: false, stage: 'plan', ...base, plan: { ...plan, missing } };
  }
  if (dryRun) {
    return { ok: true, dryRun: true, stage: 'plan', ...base, plan };
  }

  const submitted = await entry.adapter.submit({ torrentPath, meta, idempotencyKey }, prepared.ctx);
  if (!submitted || submitted.ok === false) {
    return { ok: false, stage: 'submit', ...base, submitted };
  }

  let seeding;
  if (!seed) {
    seeding = { skipped: true, reason: '--no-seed' };
  } else {
    const id = submitted.torrentId ?? submitted.offerId;
    if (!id) {
      seeding = { skipped: true, reason: '提交结果没有 torrentId/offerId' };
    } else if (typeof entry.adapter.downloadTorrent !== 'function') {
      seeding = { skipped: true, reason: '该站不支持下载重签种子' };
    } else {
      try {
        const downloaded = await entry.adapter.downloadTorrent(id, prepared.ctx);
        if (!downloaded) {
          seeding = { skipped: true, reason: '该站当前模式没有可回种的种子' };
        } else {
          const parsed = parseTorrentBuffer(downloaded.buffer);
          await downloader.addTorrent({
            buffer: downloaded.buffer,
            filename: downloaded.filename,
            savepath: savepath ?? downloader.cfg.savepath,
            category: entry.id,
            skipChecking: true,
          });
          const waited = await downloader.waitForSeeding(parsed.infoHash, { timeoutMs: seedTimeoutMs });
          seeding = {
            ok: waited.ok,
            infoHash: parsed.infoHash,
            state: waited.torrent?.state,
            progress: waited.torrent?.progress,
            reason: waited.reason,
            trackers: (waited.trackers ?? []).map((tracker) => ({ status: tracker.status, msg: tracker.msg })),
          };
        }
      } catch (err) {
        // 发布已经成功：回种失败不能伪装成发布失败，否则用户可能重试导致重复发种
        seeding = {
          ok: false,
          error: redact(err.message),
          reason: '发布已成功，但回种失败；请勿重复发布，先检查 qB / 种子 / savepath',
        };
      }
    }
  }

  const submittedId = submitted.torrentId ?? submitted.offerId;
  const ledgerPath = ledgerFile(resolveWorkDir(config));
  let ledger;
  if (!submittedId) {
    ledger = { ok: false, skipped: true, reason: '提交结果没有 torrentId/offerId，未写台账' };
  } else {
    try {
      await recordSubmission(ledgerPath, {
        site: entry.id,
        torrentId: submittedId,
        torrentName: prepared.torrent.name,
        releaseName: meta?.releaseName ?? meta?.title,
        totalSize: prepared.torrent.totalSize,
        infoHash: prepared.torrent.infoHash,
        status: 'submitted',
      });
      ledger = { ok: true, path: ledgerPath };
    } catch (err) {
      ledger = { ok: false, error: redact(err.message) };
    }
  }

  return {
    ok: true,
    stage: 'submitted',
    ...base,
    submitted,
    seeding,
    ledger,
  };
}
