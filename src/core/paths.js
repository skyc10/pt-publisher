import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { PtError } from './errors.js';

/** 展开 `~` 与 `~/...`；不做 shell 变量展开。 */
export function expandHome(input) {
  const value = String(input ?? '');
  if (value === '~') return homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2));
  return value;
}

export function defaultConfigDir() {
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'pt-publisher');
  }
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'pt-publisher');
}

export function defaultWorkDir() {
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'pt-publisher');
  }
  return join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'pt-publisher');
}

export function resolveFrom(base, input) {
  const value = expandHome(input);
  return isAbsolute(value) ? resolve(value) : resolve(base, value);
}

/** workDir：配置优先，否则 XDG data；相对路径按 base 解析。 */
export function resolveWorkDir(config, { base = process.cwd() } = {}) {
  const raw = typeof config?.workDir === 'string' ? config.workDir.trim() : '';
  if (!raw) return defaultWorkDir();
  const value = expandHome(raw);
  return isAbsolute(value) ? resolve(value) : resolve(base, value);
}

export function ledgerFile(workDir) {
  return join(workDir, 'submitted.json');
}

/** child 是否等于 parent 或位于 parent 之下；纯词法判断，不解析符号链接。 */
export function isPathInside(child, parent) {
  const c = resolve(child);
  const p = resolve(parent);
  const rel = relative(p, c);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** secret / profile / site 逻辑名：禁止路径分隔符与 `..`。 */
export function assertSafeName(name, kind = 'name') {
  const value = String(name ?? '');
  if (!SAFE_NAME.test(value) || value === '.' || value === '..') {
    throw new PtError(
      `${kind} 名称非法：${JSON.stringify(name)}（只允许字母、数字、. _ -，且不能以 . 开头）`,
      { code: 'E_NAME', exitCode: 2 },
    );
  }
  return value;
}

export async function fileExists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

/** 同目录临时文件 + rename：磁盘上不会出现半截 JSON。 */
export async function atomicWrite(file, text) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export async function readJson(file) {
  const raw = await readFile(file, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new PtError(`JSON 解析失败：${file}（${err.message}）`, { code: 'E_JSON', exitCode: 2 });
  }
}
