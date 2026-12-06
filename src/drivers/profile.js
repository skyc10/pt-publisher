import { readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { ProfileError } from '../core/errors.js';
import { assertSafeName } from '../core/paths.js';

export const DRIVERS = ['reelcore', 'nexusphp', 'nexusphp-offer'];
export const CAPABILITIES = ['search', 'download', 'upload', 'status', 'describe', 'offer'];

const DEFAULT_CAPABILITIES = {
  reelcore: ['search', 'download', 'upload', 'status', 'describe'],
  nexusphp: ['search', 'download', 'upload'],
  'nexusphp-offer': ['search', 'offer'],
};

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isHttpUrl = (value) => {
  try {
    const url = new URL(String(value));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};
const isSafeName = (value) => {
  try {
    assertSafeName(value);
    return true;
  } catch {
    return false;
  }
};

/** 填默认值，不校验。 */
export function normalizeProfile(raw, { source } = {}) {
  if (!isObject(raw)) throw new ProfileError(`profile 必须是对象：${source ?? ''}`);
  const driver = raw.driver;
  return {
    id: raw.id,
    driver,
    baseUrl: raw.baseUrl,
    apiBaseUrl: raw.apiBaseUrl,
    auth: { type: 'none', ...(raw.auth ?? {}) },
    capabilities: raw.capabilities ?? DEFAULT_CAPABILITIES[driver] ?? [],
    endpoints: { ...(raw.endpoints ?? {}) },
    form: { ...(raw.form ?? {}) },
    enums: { ...(raw.enums ?? {}) },
    search: { ...(raw.search ?? {}) },
    options: { ...(raw.options ?? {}) },
    limits: { ...(raw.limits ?? {}) },
    source,
  };
}

/** 校验 profile；返回 errors/warnings，不抛错。 */
export function validateProfile(profile, { source } = {}) {
  const errors = [];
  const warnings = [];
  const label = source ?? profile?.source ?? profile?.id ?? 'profile';

  if (!isSafeName(profile?.id)) errors.push(`${label}: id 必须是合法逻辑名（字母数字 . _ -）`);
  if (!DRIVERS.includes(profile?.driver)) {
    errors.push(`${label}: driver 只能是 ${DRIVERS.join(' / ')}`);
    return { errors, warnings };
  }
  if (!isHttpUrl(profile.baseUrl)) errors.push(`${label}: baseUrl 必须是 http(s) URL`);
  if (profile.apiBaseUrl !== undefined && !isHttpUrl(profile.apiBaseUrl)) {
    errors.push(`${label}: apiBaseUrl 必须是 http(s) URL`);
  }

  if (!isObject(profile.auth)) errors.push(`${label}: auth 必须是对象`);
  else {
    if (!['cookie', 'api-key', 'none'].includes(profile.auth.type)) {
      errors.push(`${label}: auth.type 只能是 cookie / api-key / none`);
    }
    if (profile.auth.type !== 'none' && !isSafeName(profile.auth.secret)) {
      errors.push(`${label}: auth.secret 必须是合法逻辑名`);
    }
  }

  if (!Array.isArray(profile.capabilities)) errors.push(`${label}: capabilities 必须是数组`);
  else {
    for (const capability of profile.capabilities) {
      if (!CAPABILITIES.includes(capability)) errors.push(`${label}: 未知 capability "${capability}"`);
    }
  }

  const endpoints = profile.endpoints ?? {};
  const requiredByDriver = {
    reelcore: ['create', 'metadata', 'submit', 'status', 'search', 'dlToken'],
    nexusphp: ['form', 'upload', 'search', 'download'],
    'nexusphp-offer': ['offerForm', 'offerSubmit', 'search'],
  };
  for (const key of requiredByDriver[profile.driver] ?? []) {
    if (typeof endpoints[key] !== 'string' || !endpoints[key].trim()) {
      errors.push(`${label}: endpoints.${key} 必填`);
    }
  }

  if (profile.driver === 'nexusphp') {
    if (!profile.form?.category?.select) errors.push(`${label}: form.category.select 必填`);
    if (!profile.form?.fields?.title) errors.push(`${label}: form.fields.title 必填`);
    if (!profile.form?.fields?.description) errors.push(`${label}: form.fields.description 必填`);
    if (!profile.form?.fields?.file) warnings.push(`${label}: form.fields.file 未配置，默认使用 "file"`);
  }

  if (profile.enums !== undefined && !isObject(profile.enums)) errors.push(`${label}: enums 必须是对象`);

  if (profile.limits !== undefined) {
    if (!isObject(profile.limits)) errors.push(`${label}: limits 必须是对象`);
    else {
      for (const key of ['maxTorrentBytes', 'maxContentBytes']) {
        if (profile.limits[key] !== undefined && (!Number.isInteger(profile.limits[key]) || profile.limits[key] < 0)) {
          errors.push(`${label}: limits.${key} 必须是 >= 0 的整数`);
        }
      }
      if (profile.limits.requirePrivate !== undefined && typeof profile.limits.requirePrivate !== 'boolean') {
        errors.push(`${label}: limits.requirePrivate 必须是布尔值`);
      }
    }
  }

  return { errors, warnings };
}

export async function loadProfileFile(file) {
  let raw;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    throw new ProfileError(`读取 profile 失败：${file}（${err.message}）`);
  }
  const id = raw.id ?? basename(file, '.json');
  const profile = normalizeProfile({ ...raw, id }, { source: file });
  const { errors } = validateProfile(profile, { source: file });
  if (errors.length) throw new ProfileError(errors.join('\n'), { file });
  return profile;
}

/**
 * 按目录顺序加载 profile：后者覆盖同名 id。
 * 典型顺序：内置 examples → 用户目录 → --profile-dir（私有 overlay）。
 */
export async function loadProfiles({ builtinDir, userDir, extraDirs = [] } = {}) {
  const profiles = new Map();
  const errors = [];
  const warnings = [];
  const dirs = [builtinDir, userDir, ...extraDirs].filter(Boolean);

  for (const dir of dirs) {
    let names;
    try {
      names = await readdir(dir);
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      errors.push(`profile 目录不可读：${dir}（${err.code ?? err.message}）`);
      continue;
    }

    for (const name of names.filter((item) => item.endsWith('.json')).sort()) {
      const file = join(dir, name);
      try {
        const raw = JSON.parse(await readFile(file, 'utf8'));
        const id = raw.id ?? basename(name, '.json');
        const profile = normalizeProfile({ ...raw, id }, { source: file });
        const result = validateProfile(profile, { source: file });
        warnings.push(...result.warnings);
        if (result.errors.length) {
          errors.push(...result.errors);
          continue;
        }
        if (profiles.has(id)) warnings.push(`profile "${id}" 被覆盖：${file}`);
        profiles.set(id, profile);
      } catch (err) {
        errors.push(`${file}: ${err.message}`);
      }
    }
  }

  return { profiles, errors, warnings };
}

export function resolveProfile(name, profiles) {
  if (!profiles?.has(name)) {
    throw new ProfileError(
      `找不到站点 profile "${name}"。可用：${[...(profiles?.keys?.() ?? [])].join(', ') || '（无）'}`,
    );
  }
  return profiles.get(name);
}

/** 站点配置覆盖 profile 的 baseUrl/auth/options。 */
export function mergeSiteProfile(profile, siteConfig = {}) {
  return {
    ...profile,
    baseUrl: siteConfig.baseUrl ?? profile.baseUrl,
    auth: { ...(profile.auth ?? {}), ...(siteConfig.auth ?? {}) },
    options: { ...(profile.options ?? {}), ...(siteConfig.options ?? {}) },
  };
}
