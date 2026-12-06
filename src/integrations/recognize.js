/**
 * 把 pt-tools recognize_media 的结果归一化成 meta 字段。
 * 不同版本的字段名不完全一致，这里做宽松映射，只保留有值的键。
 */
export function normalizeRecognition(raw) {
  const value = raw?.data ?? raw?.result ?? raw ?? {};
  const out = {
    tmdbId: value.tmdb_id ?? value.tmdbId ?? value.id,
    title: value.title ?? value.name ?? value.title_cn,
    originalTitle: value.original_title ?? value.original_name ?? value.title_en,
    year: value.year ?? value.release_year,
    season: value.season ?? value.season_number,
    episode: value.episode ?? value.episode_number,
    resolution: value.resolution,
    videoCodec: value.video_codec ?? value.codec,
    releaseGroup: value.release_group ?? value.group,
  };
  return Object.fromEntries(
    Object.entries(out).filter(([, item]) => item !== undefined && item !== null && item !== ''),
  );
}

/** 只补空字段，不覆盖用户已经写好的 meta。 */
export function mergeRecognition(meta, recognized) {
  const out = { ...(meta ?? {}) };
  for (const [key, value] of Object.entries(recognized ?? {})) {
    if (out[key] === undefined || out[key] === null || out[key] === '') out[key] = value;
  }
  return out;
}
