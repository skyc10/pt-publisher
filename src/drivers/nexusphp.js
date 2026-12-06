import { HttpError, PtError } from '../core/errors.js';
import { redact } from '../core/redact.js';
import { saveDebugPage } from '../core/debug.js';
import { formatSize, publicTorrent } from '../core/torrent.js';
import {
  escapeRegExp,
  fieldsToFormData,
  parseInputs,
  readTorrentInput,
  stripTags,
  stripTrailingSlash,
  unescapeHtml,
} from './util.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

const DEFAULT_NO_PERMISSION = /没有发布种子的权限|你没有权限|not allowed|permission denied/i;

function parseOptions(block, { skipZero = false } = {}) {
  const out = [];
  const re = /<option\b[^>]*value=["']?([^"'>\s]*)["']?[^>]*>([\s\S]*?)<\/option>/gi;
  let match;
  while ((match = re.exec(block))) {
    const value = match[1];
    const text = stripTags(match[2]);
    if (!text) continue;
    if (skipZero && (value === '' || value === '0')) continue;
    out.push({ value, text });
  }
  return out;
}

function attrMap(tag) {
  const attrs = {};
  for (const match of tag.matchAll(/([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    attrs[match[1].toLowerCase()] = match[3] ?? match[4] ?? match[5] ?? '';
  }
  return attrs;
}

/** 标签 checkbox 的 value 是数字，后面的文本才是「中字 / 完结」。 */
function parseTagOptions(html) {
  const out = [];
  const re = /<input\b[^>]*name=["']tags\[\d+\]\[\]["'][^>]*>/gi;
  let match;
  while ((match = re.exec(html))) {
    const attrs = attrMap(match[0]);
    const after = html.slice(re.lastIndex, re.lastIndex + 80);
    const text = stripTags(after.split('<')[0] ?? '');
    if (attrs.value) out.push({ value: attrs.value, text: text || attrs.value });
  }
  return out;
}

function findSelect(html, selector) {
  const byId = selector.startsWith('#') ? selector.slice(1) : /#([\w-]+)$/.exec(selector)?.[1];
  const byName = /\[name=["']?([^"'\]]+)["']?\]/.exec(selector)?.[1];
  let tagRe;
  let blockRe;
  if (byId) {
    tagRe = new RegExp(`<select\\b[^>]*id=["']${escapeRegExp(byId)}["'][^>]*>`, 'i');
    blockRe = new RegExp(`<select\\b[^>]*id=["']${escapeRegExp(byId)}["'][^>]*>([\\s\\S]*?)<\\/select>`, 'i');
  } else {
    const name = byName ?? selector;
    tagRe = new RegExp(`<select\\b[^>]*name=["']${escapeRegExp(name)}["'][^>]*>`, 'i');
    blockRe = new RegExp(`<select\\b[^>]*name=["']${escapeRegExp(name)}["'][^>]*>([\\s\\S]*?)<\\/select>`, 'i');
  }
  const tag = tagRe.exec(html)?.[0] ?? '';
  const block = blockRe.exec(html)?.[1] ?? '';
  return { tag, block };
}

/** 解析 NexusPHP upload.php 的分类、mode、质量下拉、标签、隐藏字段与 qr。 */
export function parseUploadForm(html, { profile } = {}) {
  const form = profile?.form ?? {};
  const { tag, block } = findSelect(html, form.category?.select ?? '#browsecat');
  const mode = /data-mode=["'](\d+)["']/i.exec(tag)?.[1] ?? String(form.category?.modeDefault ?? '4');
  const categories = parseOptions(block, { skipZero: true });

  const selects = {};
  for (const match of html.matchAll(/<select\b[^>]*name=["']([^"']+_sel\[\d+\])["'][^>]*>([\s\S]*?)<\/select>/gi)) {
    selects[match[1]] = parseOptions(match[2]);
  }

  const inputs = parseInputs(html);
  const tagOptions = parseTagOptions(html);
  const hiddenInputs = inputs
    .filter((input) => input.type === 'hidden' && input.name)
    .map((input) => ({ name: input.name, value: input.value }));
  const qrInput = inputs.find((input) => input.id === 'qr') ?? inputs.find((input) => input.name === 'qr');
  const qrValue = qrInput?.value || form.submitValue || '发布';
  const noPermission = (form.noPermissionPattern ? new RegExp(form.noPermissionPattern, 'i') : DEFAULT_NO_PERMISSION).test(
    html,
  );

  return { categories, mode, qrValue, noPermission, selects, tagOptions, hiddenInputs };
}

/** 解析 NexusPHP offers.php?add_offer=1 的类型、qr 与隐藏字段。 */
export function parseOfferForm(html, { profile } = {}) {
  const form = profile?.form ?? {};
  const { block } = findSelect(html, form.category?.select ?? '#type');
  const types = parseOptions(block, { skipZero: true });
  const inputs = parseInputs(html);
  const hiddenInputs = inputs
    .filter((input) => input.type === 'hidden' && input.name)
    .map((input) => ({ name: input.name, value: input.value }));
  const qrInput = inputs.find((input) => input.id === 'qr') ?? inputs.find((input) => input.name === 'qr');
  const qrValue = qrInput?.value || form.submitValue || '添加';
  const noPermission = (form.noPermissionPattern ? new RegExp(form.noPermissionPattern, 'i') : DEFAULT_NO_PERMISSION).test(
    html,
  );
  return { types, qrValue, noPermission, hiddenInputs };
}

/** 把「文字」或「数字」统一还原成页面 option 的 value。 */
export function resolveOption(options, input) {
  if (input == null || input === '') return undefined;
  const value = String(input).trim();
  const byValue = options.find((option) => option.value === value);
  if (byValue) return byValue.value;
  const norm = (item) => String(item).replace(/\s+/g, ' ').trim().toLowerCase();
  const needle = norm(value);
  const hit =
    options.find((option) => norm(option.text) === needle) ??
    options.find((option) => norm(option.text).includes(needle) || needle.includes(norm(option.text)));
  if (!hit) {
    throw new PtError(`选项 "${input}" 不在下拉里（可选：${options.map((option) => option.text).join(' / ')}）`, {
      code: 'E_FORM',
      exitCode: 2,
    });
  }
  return hit.value;
}

export function resolveCategory(categories, text) {
  if (!categories?.length) return undefined;
  if (!text) return categories[0];
  const needle = String(text).trim();
  return (
    categories.find((item) => item.text === needle) ??
    categories.find((item) => item.text.includes(needle)) ??
    categories.find((item) => needle.includes(item.text)) ??
    undefined
  );
}

/** 解析 NexusPHP 搜索结果表格。 */
export function parseSearchResults(html, { sizeClass = 'rowfollow' } = {}) {
  const anchors = [];
  for (const match of html.matchAll(/<a\b[^>]*>/gi)) {
    const attrs = attrMap(match[0]);
    const idMatch = /details\.php\?id=(\d+)/.exec(attrs.href ?? '');
    if (!idMatch) continue;
    anchors.push({
      id: idMatch[1],
      title: unescapeHtml(attrs.title ?? ''),
      index: match.index ?? 0,
    });
  }

  return anchors.map((anchor, index) => {
    const start = anchor.index;
    const end = index + 1 < anchors.length ? anchors[index + 1].index : Math.min(html.length, start + 8000);
    return { id: anchor.id, title: anchor.title, sizeText: extractSizeText(html.slice(start, end), sizeClass) };
  });
}

function extractSizeText(row, sizeClass) {
  const re = new RegExp(
    `class=["']?${escapeRegExp(sizeClass)}["']?[^>]*>\\s*([\\d,.]+\\s*(?:<br\\s*\\/?>\\s*)?(?:B|KB|MB|GB|TB|KiB|MiB|GiB|TiB))\\s*<`,
    'i',
  );
  const match = re.exec(row);
  return match ? match[1].replace(/<br\s*\/?>/i, ' ').replace(/\s+/g, ' ').trim() : undefined;
}

/** 从 NexusPHP 错误页里抠出提示文本。 */
export function extractError(html) {
  const match =
    /<td[^>]*class=["']?text["']?[^>]*>([\s\S]{0,400}?)<\/td>/i.exec(html) ??
    /<p[^>]*class=["']?error["']?[^>]*>([\s\S]{0,400}?)<\/p>/i.exec(html);
  const raw = match ? match[1] : html.slice(0, 300);
  return redact(stripTags(raw));
}

function addField(fields, explicit, name, value) {
  if (value === undefined || value === null || value === '') return;
  fields.push({ name, value });
  explicit.add(name);
}

/**
 * 构造 takeupload.php 的 multipart 字段。
 * 关键点：先构造显式字段，再回放隐藏 input（避免覆盖显式值）。
 */
export function buildUploadFields({ profile, meta = {}, page, torrentBuffer, torrentFilename = 'torrent.torrent', siteOptions = {} }) {
  const form = profile.form ?? {};
  const fieldMap = {
    file: 'file',
    title: 'name',
    subtitle: 'small_descr',
    description: 'descr',
    mediaInfo: 'technical_info',
    imdb: 'url',
    douban: 'pt_gen',
    qr: 'qr',
    ...(form.fields ?? {}),
  };
  const qualityMap = {
    medium: 'medium_sel[{mode}]',
    videoCodec: 'codec_sel[{mode}]',
    resolution: 'standard_sel[{mode}]',
    audioCodec: 'audiocodec_sel[{mode}]',
    team: 'team_sel[{mode}]',
    ...(form.quality ?? {}),
  };
  const blocking = new Set(form.blocking ?? ['medium', 'videoCodec', 'resolution', 'audioCodec']);

  const categoryText = meta.categoryText ?? siteOptions.category;
  const category = resolveCategory(page.categories, categoryText);
  if (!category) {
    throw new PtError(
      `分类 "${categoryText ?? ''}" 不存在（可选：${page.categories.map((item) => item.text).join(' / ')}）`,
      { code: 'E_FORM', exitCode: 2 },
    );
  }
  if (!torrentBuffer) throw new PtError('buildUploadFields: 缺少 torrentBuffer', { code: 'E_FORM', exitCode: 2 });

  const fields = [];
  const explicit = new Set();
  const values = {};
  const warnings = [];
  const mode = page.mode;

  fields.push({
    name: fieldMap.file,
    value: torrentBuffer,
    filename: torrentFilename,
    type: 'application/x-bittorrent',
  });
  explicit.add(fieldMap.file);

  addField(fields, explicit, fieldMap.title, meta.title);
  addField(fields, explicit, fieldMap.subtitle, meta.subtitle ?? '');
  addField(fields, explicit, fieldMap.imdb, meta.imdbUrl ?? '');
  addField(fields, explicit, fieldMap.douban, meta.doubanUrl ?? '');
  addField(fields, explicit, fieldMap.description, meta.description);
  addField(fields, explicit, fieldMap.mediaInfo, meta.mediaInfo);
  addField(fields, explicit, 'type', category.value);

  for (const [kind, template] of Object.entries(qualityMap)) {
    const raw = meta[kind] ?? (kind === 'team' ? siteOptions.team : undefined);
    if (raw === undefined || raw === null || raw === '') continue;
    const key = template.replace('{mode}', mode);
    const options = page.selects[key];
    if (!options?.length) {
      warnings.push(`页面没有 ${key} 下拉，已跳过 ${kind}`);
      continue;
    }
    const alias = profile.enums?.[kind]?.[String(raw).trim().toLowerCase()] ?? raw;
    try {
      const value = resolveOption(options, alias);
      addField(fields, explicit, key, value);
      values[kind] = value;
    } catch (err) {
      if (blocking.has(kind)) throw err;
      warnings.push(err.message);
    }
  }

  const tagsField = (form.tags ?? 'tags[{mode}][]').replace('{mode}', mode);
  for (const tag of meta.tags ?? []) {
    const value = page.tagOptions?.length ? resolveOption(page.tagOptions, tag) : tag;
    addField(fields, explicit, tagsField, value);
  }

  addField(fields, explicit, fieldMap.qr, page.qrValue ?? form.submitValue ?? '发布');

  for (const hidden of page.hiddenInputs ?? []) {
    if (!explicit.has(hidden.name)) fields.push({ name: hidden.name, value: hidden.value });
  }

  return { fields, category, mode, values, warnings };
}

/** 构造 offers.php?new_offer=1 的 urlencoded 字段。 */
export function buildOfferFields({ profile, meta = {}, page, siteOptions = {} }) {
  const form = profile.form ?? {};
  const fieldMap = {
    type: 'type',
    title: 'name',
    poster: 'picture',
    description: 'body',
    qr: 'qr',
    ...(form.fields ?? {}),
  };
  const categoryText = meta.categoryText ?? siteOptions.category;
  const category = resolveCategory(page.types, categoryText);
  if (!category) {
    throw new PtError(`类型 "${categoryText ?? ''}" 不存在（可选：${page.types.map((item) => item.text).join(' / ')}）`, {
      code: 'E_FORM',
      exitCode: 2,
    });
  }

  const fields = [];
  const explicit = new Set();
  addField(fields, explicit, fieldMap.type, category.value);
  addField(fields, explicit, fieldMap.title, meta.title);
  addField(fields, explicit, fieldMap.poster, meta.posterUrl ?? '');
  addField(fields, explicit, fieldMap.description, meta.description);
  addField(fields, explicit, fieldMap.qr, page.qrValue ?? form.submitValue ?? '添加');
  for (const hidden of page.hiddenInputs ?? []) {
    if (!explicit.has(hidden.name)) fields.push({ name: hidden.name, value: hidden.value });
  }
  return { fields, category };
}

function endpoint(baseUrl, template) {
  return `${baseUrl}${template.startsWith('/') ? '' : '/'}${template}`;
}

async function writeDebugPage(ctx, html) {
  if (!ctx.workDir) return undefined;
  try {
    return await saveDebugPage({ workDir: ctx.workDir, siteId: ctx.siteId, html });
  } catch {
    // 调试落盘失败不影响主错误
    return undefined;
  }
}

async function fetchPage(ctx, template, parser) {
  const response = await ctx.request(endpoint(ctx.baseUrl, template), {
    headers: { Cookie: ctx.cookie, 'User-Agent': UA },
    logger: ctx.logger,
  });
  if (response.status !== 200) {
    throw new HttpError(`读取表单失败：HTTP ${response.status}`, { status: response.status, url: response.url });
  }
  return parser(response.text, { profile: ctx.profile });
}

function planUpload({ input, ctx, torrentInput }) {
  const meta = input.meta ?? {};
  const missing = [];
  const warnings = [];
  if (!input.torrentPath && !input.torrentBuffer) missing.push('torrent（.torrent 文件路径或 Buffer）');
  if (!meta.categoryText && !ctx.profile.options?.category) missing.push('meta.categoryText');
  if (!meta.title) missing.push('meta.title');
  if (!meta.description) missing.push('meta.description');
  if (!meta.mediaInfo) missing.push('meta.mediaInfo');

  const page = ctx.page;
  let category;
  if (page && (meta.categoryText ?? ctx.profile.options?.category)) {
    category = resolveCategory(page.categories, meta.categoryText ?? ctx.profile.options.category);
    if (!category) {
      missing.push(`categoryText 在页面分类里找不到：${JSON.stringify(meta.categoryText)}`);
    }
  }
  if (!page) missing.push('站点上传表单（无法读取 upload.php）');
  if (torrentInput?.torrent.pieceCount > 20000) {
    warnings.push(`分片数 ${torrentInput.torrent.pieceCount} 偏多，NexusPHP 可能报 Too many pieces（建议 mktorrent -l 21）`);
  }
  if (meta.mediaInfo && String(meta.mediaInfo).split('\n').length > 5) {
    warnings.push(`mediaInfo 共 ${String(meta.mediaInfo).split('\n').length} 行，plan 只显示前 5 行`);
  }

  const steps = [];
  if (page && torrentInput) {
    steps.push({ name: 'fetch-form', method: 'GET', path: ctx.profile.endpoints.form });
    steps.push({
      name: 'takeupload',
      method: 'POST',
      path: ctx.profile.endpoints.upload,
      multipart: { file: '<torrent>', type: category?.value, name: meta.title },
    });
  }

  return {
    site: ctx.siteId,
    driver: 'nexusphp',
    baseUrl: ctx.baseUrl,
    torrent: publicTorrent(torrentInput?.torrent),
    torrentSize: torrentInput ? formatSize(torrentInput.buffer.length) : null,
    category: category ?? null,
    mode: page?.mode ?? null,
    missing,
    warnings,
    steps,
  };
}

async function submitUpload({ input, ctx }) {
  const page = ctx.page ?? (await ctx.fetchForm());
  const torrentInput = await readTorrentInput(input);
  if (!torrentInput) throw new PtError('缺少 .torrent 路径或 Buffer', { code: 'E_INPUT', exitCode: 2 });
  const built = buildUploadFields({
    profile: ctx.profile,
    meta: input.meta ?? {},
    page,
    torrentBuffer: torrentInput.buffer,
    torrentFilename: input.torrentFilename ?? 'torrent.torrent',
    siteOptions: ctx.profile.options ?? {},
  });

  const response = await ctx.request(endpoint(ctx.baseUrl, ctx.profile.endpoints.upload), {
    method: 'POST',
    headers: { Cookie: ctx.cookie, 'User-Agent': UA },
    body: fieldsToFormData(built.fields),
    timeoutMs: 120_000,
    retryOnPost: false,
    logger: ctx.logger,
  });

  const finalUrl = response.finalUrl ?? response.url ?? '';
  const idMatch =
    /details\.php\?id=(\d+)/.exec(finalUrl) ??
    /download\.php\?id=(\d+)/.exec(response.text) ??
    /details\.php\?id=(\d+)/.exec(response.text);
  if (!idMatch) {
    const debugFile = await writeDebugPage(ctx, response.text);
    const error = new HttpError(`NexusPHP 发布失败：HTTP ${response.status}，页面提示：${extractError(response.text)}`, {
      status: response.status,
      url: response.url,
    });
    error.debugFile = debugFile;
    throw error;
  }

  return {
    ok: true,
    site: ctx.siteId,
    torrentId: idMatch[1],
    url: `${ctx.baseUrl}/details.php?id=${idMatch[1]}`,
    infoHash: torrentInput.torrent.infoHash,
    category: built.category.text,
    mode: built.mode,
    values: built.values,
    warnings: built.warnings,
  };
}

function planOffer({ input, ctx }) {
  const meta = input.meta ?? {};
  const missing = [];
  if (!meta.categoryText && !ctx.profile.options?.category) missing.push('meta.categoryText');
  if (!meta.title) missing.push('meta.title');
  if (!meta.description) missing.push('meta.description');
  const page = ctx.page;
  let category;
  if (page && (meta.categoryText ?? ctx.profile.options?.category)) {
    category = resolveCategory(page.types, meta.categoryText ?? ctx.profile.options.category);
    if (!category) missing.push(`categoryText 找不到：${JSON.stringify(meta.categoryText)}`);
  }
  if (!page) missing.push('站点候选表单（无法读取 offers.php?add_offer=1）');
  return {
    site: ctx.siteId,
    driver: 'nexusphp-offer',
    baseUrl: ctx.baseUrl,
    category: category ?? null,
    missing,
    warnings: [],
    steps: page
      ? [
          { name: 'fetch-form', method: 'GET', path: ctx.profile.endpoints.offerForm },
          { name: 'new_offer', method: 'POST', path: ctx.profile.endpoints.offerSubmit, form: { type: category?.value, name: meta.title } },
        ]
      : [],
  };
}

async function submitOffer({ input, ctx }) {
  const page = ctx.page ?? (await ctx.fetchForm());
  const built = buildOfferFields({
    profile: ctx.profile,
    meta: input.meta ?? {},
    page,
    siteOptions: ctx.profile.options ?? {},
  });
  const form = new URLSearchParams();
  for (const field of built.fields) form.set(field.name, String(field.value ?? ''));

  const response = await ctx.request(endpoint(ctx.baseUrl, ctx.profile.endpoints.offerSubmit), {
    method: 'POST',
    headers: { Cookie: ctx.cookie, 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
    timeoutMs: 60_000,
    retryOnPost: false,
    logger: ctx.logger,
  });

  const finalUrl = response.finalUrl ?? response.url ?? '';
  const idMatch =
    /offers\.php\?id=(\d+)/.exec(finalUrl) ??
    /\?id=(\d+)(?:&|&amp;)off_details=1/.exec(response.text) ??
    /\?id=(\d+)(?:&|&amp;)(?:vote|offer_vote)/.exec(response.text);
  const isDetail = /候选详情/.test(response.text.slice(0, 600));
  if (!idMatch && !isDetail) {
    const debugFile = await writeDebugPage(ctx, response.text);
    const error = new HttpError(`NexusPHP 候选提交失败：HTTP ${response.status}，页面提示：${extractError(response.text)}`, {
      status: response.status,
      url: response.url,
    });
    error.debugFile = debugFile;
    throw error;
  }

  return {
    ok: true,
    site: ctx.siteId,
    offerId: idMatch?.[1],
    url: idMatch?.[1] ? `${ctx.baseUrl}/offers.php?id=${idMatch[1]}&off_details=1` : ctx.baseUrl,
  };
}

/**
 * 创建 NexusPHP 适配器。上传型与候选型共用解析/搜索逻辑，按 profile.driver 分支。
 */
export function createNexusPhp(profile, siteConfig = {}) {
  const isOffer = profile.driver === 'nexusphp-offer';

  const adapter = {
    id: siteConfig.id ?? profile.id,
    driver: profile.driver,
    capabilities: profile.capabilities,
    profile,
    site: siteConfig,

    prepareContext(ctx) {
      const template = isOffer ? ctx.profile.endpoints.offerForm : ctx.profile.endpoints.form;
      ctx.fetchForm = () => fetchPage(ctx, template, isOffer ? parseOfferForm : parseUploadForm);
      return ctx;
    },

    /** doctor 用：只发一个轻量 GET，判断 Cookie 是否还有效。 */
    async probe(ctx) {
      const template = isOffer
        ? ctx.profile.endpoints.offerForm
        : (ctx.profile.endpoints.search ?? ctx.profile.endpoints.form);
      const url = endpoint(ctx.baseUrl, template.replace('{q}', 'test'));
      const headers = { 'User-Agent': UA };
      if (ctx.cookie) headers.Cookie = ctx.cookie;
      const response = await ctx.request(url, { headers, timeoutMs: 8000, retries: 0, logger: ctx.logger });
      const body = String(response.text ?? '');
      if (response.status !== 200) {
        return { ok: false, status: response.status, detail: `HTTP ${response.status}` };
      }
      const loginPage =
        /takelogin\.php|name=["']username["']|登录/.test(body.slice(0, 3000)) && !/torrents\.php/.test(body);
      if (loginPage) return { ok: false, status: response.status, detail: '返回登录页，Cookie 可能已失效' };
      return { ok: true, status: response.status, detail: 'HTTP 200' };
    },

    async plan(input, ctx) {
      const torrentInput = isOffer ? undefined : await readTorrentInput(input).catch(() => undefined);
      const page = ctx.page ?? (ctx.fetchForm ? await ctx.fetchForm() : undefined);
      const pageCtx = { ...ctx, page };
      return isOffer ? planOffer({ input, ctx: pageCtx }) : planUpload({ input, ctx: pageCtx, torrentInput });
    },

    async submit(input, ctx) {
      return isOffer ? submitOffer({ input, ctx }) : submitUpload({ input, ctx });
    },

    async findExisting(query, ctx) {
      const template = ctx.profile.endpoints.search;
      const url = endpoint(ctx.baseUrl, template.replace('{q}', encodeURIComponent(String(query ?? '').trim())));
      const response = await ctx.request(url, {
        headers: { Cookie: ctx.cookie, 'User-Agent': UA },
        logger: ctx.logger,
      });
      if (response.status !== 200) {
        throw new HttpError(`NexusPHP 搜索失败：HTTP ${response.status}`, { status: response.status, url });
      }
      return parseSearchResults(response.text, { sizeClass: ctx.profile.search?.sizeClass ?? 'rowfollow' });
    },

    async downloadTorrent(id, ctx) {
      if (isOffer) return null;
      const url = endpoint(ctx.baseUrl, ctx.profile.endpoints.download.replace('{id}', encodeURIComponent(String(id))));
      const response = await ctx.request(url, {
        headers: { Cookie: ctx.cookie, 'User-Agent': UA },
        timeoutMs: 60_000,
        logger: ctx.logger,
      });
      if (response.status !== 200) {
        throw new HttpError(`NexusPHP 下载种子失败：HTTP ${response.status}`, { status: response.status, url });
      }
      if (response.bytes[0] !== 0x64) {
        throw new HttpError('NexusPHP 下载回来的不是 bencode 字典（可能被登录页拦截）', { url });
      }
      return { buffer: response.bytes, filename: `${ctx.siteId}_${id}.torrent` };
    },
  };

  return adapter;
}
