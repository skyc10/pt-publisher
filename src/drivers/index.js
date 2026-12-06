import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultConfigDir } from '../core/paths.js';
import { buildSiteContext } from './context.js';
import { createNexusPhp } from './nexusphp.js';
import { createReelCore } from './reelcore.js';
import { loadProfiles, resolveProfile } from './profile.js';

export const BUILTIN_PROFILES_DIR = fileURLToPath(new URL('../../profiles', import.meta.url));

const FACTORIES = {
  reelcore: createReelCore,
  nexusphp: createNexusPhp,
  'nexusphp-offer': createNexusPhp,
};

/**
 * 加载 profile 并把 config.sites 实例化成 adapter。
 * profile 覆盖顺序：内置 examples → 用户配置目录 → --profile-dir。
 */
export async function createSiteRegistry({ config, profileDirs = [], secretsDir, env = process.env, logger, request } = {}) {
  const loaded = await loadProfiles({
    builtinDir: BUILTIN_PROFILES_DIR,
    userDir: join(defaultConfigDir(), 'profiles'),
    extraDirs: profileDirs,
  });

  const sites = new Map();
  const errors = [...loaded.errors];
  const warnings = [...loaded.warnings];

  for (const [id, siteConfig] of Object.entries(config.sites ?? {})) {
    if (siteConfig.enabled === false) continue;
    let profile;
    try {
      profile = resolveProfile(siteConfig.profile, loaded.profiles);
    } catch (err) {
      errors.push(`sites.${id}: ${err.message}`);
      continue;
    }
    const factory = FACTORIES[profile.driver];
    if (!factory) {
      errors.push(`sites.${id}: 不支持的 driver "${profile.driver}"`);
      continue;
    }
    const adapter = factory(profile, { ...siteConfig, id });
    sites.set(id, { id, config: siteConfig, profile, adapter });
  }

  return { profiles: loaded.profiles, sites, errors, warnings };
}

/** 构造某个站点的运行上下文，并让 driver 注入它需要的 fetchForm。 */
export async function siteContext(entry, options = {}) {
  const ctx = await buildSiteContext({
    siteId: entry.id,
    siteConfig: entry.config,
    profile: entry.profile,
    ...options,
  });
  entry.adapter.prepareContext?.(ctx);
  return ctx;
}
