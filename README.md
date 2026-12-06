# pt-publisher

一个「单机优先」的 PT 发种器：**本机制种 → 准备素材 → 发布 → 下载站点重签种 → 本机 qBittorrent 回种**。

目标是把发种从「每次写脚本」变成一条可重复的命令；站点通过 **driver + profile** 接入，不把任何一家 PT 站写死。CLI 与 DSH 插件共用同一套核心。

> 当前版本：**v0.1（P0 完成）**。已完成配置系统、secrets、driver/profile 抽象、脱敏与 HTTP 安全策略、`doctor`、`plan` / `publish` 单机闭环、qB `skip_checking` 回种、`make` / `prepare` 与 DSH 插件壳。
>
> License：MIT。仓库地址：`https://github.com/skyc10/pt-publisher`，包名 `@skyc10/pt-publisher`。

---

## 1. 当前能做什么

| 能力 | 状态 |
|---|---|
| 配置加载与校验（`config check`） | ✅ |
| secrets 读取（文件 0600 / `PT_SECRET_*` 环境变量） | ✅ |
| 站点 profile 加载/覆盖（内置示例 → 用户目录 → `--profile-dir`） | ✅ |
| driver：`reelcore` / `nexusphp` / `nexusphp-offer` | ✅ |
| 站点列表（`sites list`） | ✅ |
| 脱敏（JSON Cookie、path 型 passkey、header、query） | ✅ |
| HTTP：POST 默认不重试、GET 重试、超时 | ✅ |
| bencode 深度/大小限制、torrent 解析/文件清单比对 | ✅ |
| 本地台账（原子写、损坏告警、导出） | ✅ |
| `limits` 强制（`.torrent` 大小 / 单种内容 / `private=1`） | ✅ |
| `doctor` 轻量自检（Node / 配置 / 凭据 / workDir / 工具链 / qB / 站点） | ✅ |
| `plan` / `publish` 单机闭环 + qB `skip_checking` 回种 | ✅ |
| `make` / `prepare`（制种 + 截图 + 图床） | ✅ |
| DSH 插件壳与 `pt_*` 工具 | ✅ |

---

## 2. 快速开始

要求：Node.js >= 20。

```bash
git clone https://github.com/skyc10/pt-publisher.git pt-publisher
cd pt-publisher
npm link            # 或 npm install -g .
pt-publisher --version
```

### 2.1 准备配置

```bash
# Linux / macOS
mkdir -p ~/.config/pt-publisher
cp config.example.json ~/.config/pt-publisher/config.json

# Windows（PowerShell 里用 %APPDATA%）
# %APPDATA%\pt-publisher\config.json
```

也可以把配置放在当前目录的 `pt-publisher.config.json`，或用 `--config <file>` 指定。查找顺序：

```
--config  >  PT_PUBLISHER_CONFIG  >  ./pt-publisher.config.json  >  ~/.config/pt-publisher/config.json
```

### 2.2 准备凭据

默认从 `secretsDir`（示例为 `~/.config/pt-publisher/secrets/`）读取**单行纯值**，文件名就是配置里的 `secret`：

```text
~/.config/pt-publisher/secrets/
├── my-site-cookie      # 浏览器导出的整条 Cookie
├── site-api-key        # ReelCore / API 站的 X-API-Key
└── qb-default          # qB 密码，或 QB_USER=... / QB_PASS=... 两行
```

权限建议 `chmod 600`；`doctor` 会检查过宽权限。也可以完全不用文件，改用环境变量：

```bash
export PT_SECRET_MY_SITE_COOKIE='...'
export PT_SECRET_QB_DEFAULT='...'
```

环境变量名规则：`PT_SECRET_` + 逻辑名大写、非字母数字转 `_`。

### 2.3 校验

```bash
pt-publisher config check
pt-publisher sites list
```

输出示例：

```text
配置文件：/home/me/.config/pt-publisher/config.json
模式：standalone
工作目录：/home/me/.local/share/pt-publisher
站点：my-site
下载器：default
✅ 配置校验通过
```

```text
ID       DRIVER    CAPABILITIES            BASEURL
my-site  nexusphp  search,download,upload  https://pt.example.com
```

`config check` 只校验结构，不联网、不读取凭据；`sites list` 会加载 profile，但不会读取 secrets。

### 2.4 doctor：轻量只读自检

```bash
pt-publisher doctor
pt-publisher doctor --json
```

检查项：

| 检查 | 方式 | 不通过时 |
|---|---|---|
| Node.js | `process.version` | 要求 >= 20 |
| 配置 | `config check` 同一套校验 | 缺字段 / 类型错 |
| 凭据 | 只检查存在性、0600 权限、来源（file/env） | 缺文件、权限过宽（warn） |
| workDir | 写一个临时探针再删除 | EROFS / EACCES |
| 工具链 | `mktorrent -h`、`ffmpeg -version`、`ffprobe -version`、`mediainfo --Version` | 未安装 |
| qB | 登录 + `GET /api/v2/app/version` | 401 / 隧道 / Host 头 |
| 站点 | driver `probe()`：一个轻量只读 GET | Cookie 过期 / API Key 无 read scope |
| pt-tools（可选） | `initialize` + `get_downloader_stats` | MCP 不可达 / token 无效 |

`doctor` 不会加种、不会发种、不会输出 Cookie / API Key / passkey / qB 密码 / pt-tools token；所有 detail 都先过 `redact()`。

### 2.5 plan / publish：单机闭环

```bash
# 1) 只读预检：策略 + 站点表单 + 请求序列
pt-publisher plan --site my-site --torrent ./x.torrent --meta ./meta.json

# 2) 默认 dry-run：只 plan，退出码 3
pt-publisher publish --site my-site --torrent ./x.torrent --meta ./meta.json

# 3) 真正提交 + 回种
pt-publisher publish --site my-site --torrent ./x.torrent --meta ./meta.json --yes

# 可选
--no-seed                 # 只发布，不下载重签种/不加 qB
--savepath /data/media    # 覆盖 qB savepath
--downloader default      # 指定下载器
--seed-timeout 60000      # 等做种超时（毫秒）
```

`plan` / `publish` 在提交前会强制检查：

- `.torrent` 文件字节数 ≤ `limits.maxTorrentBytes`；
- 种子内容总字节数 ≤ `limits.maxContentBytes`（0 = 不限制）；
- `limits.requirePrivate=true` 时，种子必须 `private=1`。

任一不满足会直接返回 `ok:false`，不会进入站点提交。`publish --yes` 成功后：

1. 调站点 `submit` 拿 `torrentId`；
2. 下载站点重签 `.torrent`；
3. qB `torrents/add` 带 `skip_checking=true`；
4. 等 `progress=1` 且 `uploading/stalledUP`（带 settle 二次确认）；
5. 写本地台账 `workDir/submitted.json`。

### 2.6 make / prepare：制种与素材

```bash
# 生成私有 v1 种子：默认 -p，piece length 自动，announce 用占位 tracker
pt-publisher make \
  --path /data/media/Test.Release \
  --output ./x.torrent \
  --announce https://tracker.example.com/announce

# 生成 MediaInfo + 3 张截图；imageHost=none 时只写本地 JPG，不联网
pt-publisher prepare \
  --video /data/media/Test.Release/movie.mkv \
  --out ./meta.json

# 也可以给目录，自动找体积最大的视频
pt-publisher prepare --path /data/media/Test.Release --out ./meta.json
```

`make`：

- 默认 `-p`（`private=1`），不会生成公开种子；
- `-l` 按内容体积自动选择（1 GiB→18、10 GiB→21、100 GiB→24），把 piece 数控制在 8000 左右、上限 20000；
- 未传 `--announce` 时用 `config.make.announce` 的占位 tracker；正式发种前换成站点 announce；
- 生成后回读 `.torrent`，校验 `private=1` 与 infoHash。

`prepare`：

- MediaInfo 自动把 `Complete name` / `Folder name` / `File name` 裁剪为文件名或 `.`，不泄露本机/VPS 目录；
- 截图 3 张 1920 宽 JPG，单张强制 ≤ `media.maxScreenshotBytes`（默认 2 MB），超限自动提高 `-q:v` 重编码；
- ffmpeg 固定带 `-nostdin`，不会在后台等待标准输入；
- `imageHost.type=none`：只返回本地路径，`meta.screenshots` 也是本地路径，**不联网、不报错**；
- `imageHost.type=lsky`：上传后 `meta.screenshots` 写外链，返回 `url` / `bbcode`。

### 2.7 DSH 插件

安装：Plugin Manager → Add plugin → 选择本仓库目录（或对 agent 使用 `plugin_manager install_bundle`，target 传本地绝对路径 / npm spec）。包清单已声明 `dsh.bundle.patch`，安装后自动挂载 `pt_*` 工具。

| 工具 | 作用 |
|---|---|
| `pt_doctor` | 轻量只读自检 |
| `pt_plan` | limits + 站点表单 + 请求序列（只读） |
| `pt_submit` | `confirm=false` 只 plan；`confirm=true` 提交并回种 |
| `pt_make` | mktorrent 生成私有 v1 种子 |
| `pt_prepare` | MediaInfo + 截图 + 可选图床上传 |
| `pt_scan` | 大小/分片/private/limits/passkey 检查 |
| `pt_ledger` | 台账 list / export / add / rm |
| `pt_status` | 站点状态（目前 ReelCore） |
| `pt_search` | pt-tools 搜索资源（只读） |
| `pt_grab` | pt-tools 推送下载；`confirm=false` 预览 |
| `pt_organize` | pt-tools 整理入库；`confirm=false` 预览 |

- 配置默认读 `~/.config/pt-publisher/config.json`；也可在插件行 `config.configPath` 指定。
- 所有工具返回 lossless JSON（无 `undefined` 键）、统一过 `redact()`，且只返回摘要/预览，不灌完整 MediaInfo。
- 插件展示元数据在 `locale/{zh,en}.json`，图标 `icon.svg`，详情 `docs/DETAIL.md`。

### 2.8 接入 pt-tools：找资源 → 下载 → 整理 → 发种

`integrations.ptTools` 是**可选**桥接；未启用时所有单机命令与 `doctor` 零影响。

```json
"integrations": {
  "ptTools": {
    "enabled": true,
    "url": "https://pt-tools.example.com/mcp",
    "tokenSecret": "pt_tools_token",
    "defaultDownloaderId": 1,
    "timeoutMs": 30000
  }
}
```

token 放 `secretsDir/pt_tools_token`，或 `export PT_SECRET_PT_TOOLS_TOKEN=...`。

```bash
# 找资源（只读）
pt-publisher search "Frieren" --sites site-a,site-b --free-only --limit 20

# 推下载：默认 confirm=false，只预览；--yes 才真正推送
pt-publisher grab --site my-site --torrent-id 12345 --downloader-id 1
pt-publisher grab --site my-site --torrent-id 12345 --downloader-id 1 --yes

# 整理：默认 preview；--yes 才 organize_media
pt-publisher organize --hash <hash> --downloader-id 1 --tmdb-id 12345 --media-type tv
pt-publisher organize --hash <hash> --downloader-id 1 --tmdb-id 12345 --media-type tv --yes

# 发种前识别：自动预填 tmdb_id / 中英文名 / 年份 / 季集 / 分辨率 / 编码 / 制作组
pt-publisher prepare --video /data/media/.../movie.mkv --out meta.json --recognize

# 发布回种成功后整理入库（失败不覆盖发布成功状态）
pt-publisher publish --site my-site --torrent x.torrent --meta meta.json --yes --organize
```

`doctor` 在 `ptTools.enabled=true` 时额外执行一次 `initialize` + `get_downloader_stats` 只读探活；token 只从 secrets 读，输出与日志均经 `redact()`，不会回显 Bearer Token。

---

## 3. 配置说明

最小可用配置：

```json
{
  "version": 1,
  "mode": "standalone",
  "workDir": "~/.local/share/pt-publisher",
  "secretsDir": "~/.config/pt-publisher/secrets",
  "defaults": { "sites": ["my-site"], "downloader": "default" },
  "sites": {
    "my-site": {
      "profile": "nexusphp.example",
      "baseUrl": "https://pt.example.com",
      "enabled": true,
      "auth": { "type": "cookie", "secret": "my-site-cookie" },
      "options": { "category": "电影", "team": "Other" }
    }
  },
  "downloaders": {
    "default": {
      "type": "qbittorrent",
      "baseUrl": "http://127.0.0.1:8080",
      "username": "admin",
      "secret": "qb-default",
      "savepath": "/data/media",
      "category": "pt"
    }
  },
  "imageHost": { "type": "none" },
  "integrations": {
    "ptTools": {
      "enabled": false,
      "url": "https://pt-tools.example.com/mcp",
      "tokenSecret": "pt_tools_token",
      "defaultDownloaderId": 1,
      "timeoutMs": 30000
    }
  },
  "media": {
    "ffmpeg": "ffmpeg",
    "ffprobe": "ffprobe",
    "mediainfo": "mediainfo",
    "mktorrent": "mktorrent",
    "screenshots": 3,
    "width": 1920,
    "maxScreenshotBytes": 2097152
  },
  "make": {
    "announce": "https://tracker.example.com/announce",
    "pieceLength": 0,
    "threads": 1
  },
  "limits": {
    "minIntervalMs": 60000,
    "maxBatch": 5,
    "maxTorrentBytes": 10485760,
    "maxContentBytes": 107374182400,
    "requirePrivate": true
  },
  "http": { "timeoutMs": 30000, "retries": 2, "retryOnPost": false },
  "logging": { "level": "info" }
}
```

| 字段 | 说明 |
|---|---|
| `mode` | `standalone`（默认，单机）；`relay`（双机接力，P1） |
| `workDir` | 台账、导出、临时文件目录；默认 XDG data |
| `secretsDir` | 凭据目录；每个文件一个逻辑名 |
| `defaults.sites` | 默认发种站点 id 列表 |
| `defaults.downloader` | 默认下载器 id |
| `sites.<id>.profile` | profile 名称（对应 `profiles/<name>.json` 的 `id`） |
| `sites.<id>.baseUrl` | 覆盖 profile 的站点地址 |
| `sites.<id>.auth` | `cookie` / `api-key` / `none`，`secret` 是逻辑名 |
| `downloaders.<id>.savepath` | qB 的保存路径（qB 容器内路径） |
| `imageHost.type` | `none`（默认，本地截图）或 `lsky`（上传外链） |
| `integrations.ptTools.enabled` | 是否启用 pt-tools MCP 桥接，默认 `false` |
| `integrations.ptTools.url` | pt-tools MCP Streamable HTTP 地址 |
| `integrations.ptTools.tokenSecret` | Bearer token 的逻辑名（文件或 `PT_SECRET_*`） |
| `integrations.ptTools.defaultDownloaderId` | 默认 pt-tools downloader_id |
| `integrations.ptTools.timeoutMs` | MCP 请求超时，默认 30000 |
| `media.maxScreenshotBytes` | 单张截图上限，默认 2 MB |
| `make.announce` | mktorrent 的占位 announce |
| `make.pieceLength` | 0 = 自动（18–25）；也可手动指定 |
| `make.threads` | mktorrent 线程数，默认 1 |
| `limits.maxTorrentBytes` | `.torrent` 文件字节上限；默认 10 MiB，0 = 不限制 |
| `limits.maxContentBytes` | 单种内容总字节上限；示例 100 GiB，0 = 不限制 |
| `limits.requirePrivate` | 必须 `private=1`；默认 `true` |
| `limits.minIntervalMs` | 批量 flow 的站点间隔（P0 单站命令不涉及） |
| `limits.maxBatch` | 批量 flow 的单次站点数上限（P0 单站命令不涉及） |
| `http.retryOnPost` | 默认 `false`；非幂等 POST 不自动重试 |
| `logging.level` | `error` / `warn` / `info` / `debug` |

完整的 JSON Schema 在 [`schema/config.schema.json`](./schema/config.schema.json)。

---

## 4. 站点 profile

公开仓库只带两个**通用示例**，不含任何真实站点的私有配置：

| 文件 | driver | 适用 |
|---|---|---|
| `profiles/nexusphp.example.json` | `nexusphp` | 标准 NexusPHP 上传表单（`upload.php` → `takeupload.php`） |
| `profiles/reelcore.example.json` | `reelcore` | ReelCore 开放 API（create → metadata → submit） |

### 4.1 NexusPHP 示例要点

- `form.category.select`：分类下拉，默认 `#browsecat`；
- `form.category.modeAttr`：`data-mode`，不要写死 `4`，driver 会从页面读取；
- `form.fields`：把 meta 字段映射到站点 input 名；
- `form.quality`：`medium_sel[{mode}]`、`codec_sel[{mode}]`…；
- `form.tags`：`tags[{mode}][]`；
- `enums`：把日常写法归一化成站点文字（如 `2160p → 4K`、`DDP 5.1 → DD/AC3`、`x265 → H.265(HEVC)`）；
- 隐藏字段（`form_token` / `csrf_token` / `takeupload`）由 driver 自动回放，不需要逐站写代码；
- `limits`：可选，覆盖 `config.limits`（例如某站单种上限更低时）。

### 4.2 新增一个同类站

1. 复制 `profiles/nexusphp.example.json` 为 `~/.config/pt-publisher/profiles/my-site.json`；
2. 改 `id`、`baseUrl`、`endpoints`、`form`、`enums`；
3. 在 `config.sites.my-site.profile` 填 `my-site`；
4. `pt-publisher sites list` 确认 driver 与能力；
5. 后续 `plan` 会先拉 `upload.php` 校验分类/枚举，再生成请求序列。

同名 id 的加载顺序：**内置示例 → 用户目录 → `--profile-dir`**，后者覆盖前者。私有站点配置建议放 `profiles/private/`（已在 `.gitignore`）。

### 4.3 能力声明

`capabilities` 决定 `flow` 的行为，而不是站点名：

- `search`：能查重；
- `download`：能下载重签种子；
- `upload`：能直发；
- `offer`：只能提交候选；
- `status` / `describe`：能查状态 / 详情。

---

## 5. 安全边界

- **凭据只从 secrets 读**：不写进 config、不进 Git、不进日志；日志统一过 `redact`。
- **POST 默认不重试**：避免「服务端已写入、客户端超时重试」导致重复发种；确需重试必须显式 `retryOnPost: true`。
- **`*.torrent` 永不入库**：`.gitignore` 已加入；`.torrent` 的 announce 带 passkey。
- **`publicTorrent()`**：`plan` 输出会剔除 `announce` / `announce-list`，避免 passkey 回显。
- **错误页脱敏落盘**：NexusPHP 提交失败时写 `workDir/debug/<site>-error-<timestamp>.html`，内容先过 `redact()`；不会落到进程 CWD。
- **`doctor` 只读**：qB 只做 login + `app/version`；站点只发一个 `probe()` GET；输出不含任何凭据值。
- **MediaInfo 脱敏**：`Complete name` / `Folder name` / `File name` 只保留文件名或 `.`，不泄露本机/VPS 目录。
- **`make` 私有种子**：默认 `-p`（private=1），piece length 自动，生成后回读校验。
- **`prepare` 默认不联网**：`imageHost=none` 只生成本地 JPG，单张 <= `media.maxScreenshotBytes`；`lsky` 才上传。
- **DSH 返回契约**：所有 `pt_*` 工具出口 `toJson(redact(...))`，无 `undefined` 键，只返回摘要/预览。
- **路径与名称校验**：secret/profile 逻辑名只允许 `[A-Za-z0-9._-]`；后续 relay 的路径守卫会拒绝 `..` 穿越。
- **bencode 限制**：默认 `maxDepth=64`、`maxBytes=64 MiB`，避免恶意种子打爆栈。
- **不做验证码/风控绕过**：遇到人机验证应停下，由用户处理。

> 公开仓库不包含任何真实站点 profile、Cookie、API Key、个人台账或内部部署脚本。

---

## 6. 目录结构

```text
bin/
  pt-publisher.js          # CLI 入口
src/
  cli/                     # 命令解析与输出
  core/                    # config / secrets / paths / redact / http / torrent / ledger / match / policy / debug
  drivers/                 # profile 加载 + reelcore / nexusphp 驱动 + 站点上下文
  downloaders/             # qBittorrent 客户端与下载器工厂
  media/                   # mktorrent 制种、MediaInfo 脱敏、ffmpeg 截图
  imagehosts/              # lsky 图床
  integrations/            # pt-tools MCP client + recognize 映射
  app/                     # site.js（plan/publish）、prepare.js（素材）
  doctor.js                # 轻量只读自检
  plugin/                  # DSH 插件壳 + pt_* 工具
profiles/                  # 通用示例 profile（不含真实站点）
schema/                    # config JSON Schema
test/                      # node:test 单元测试
test-support/              # 测试辅助（bencode 编码器、临时目录）
locale/                    # DSH 插件展示元数据
icon.svg                   # DSH 插件图标
docs/DETAIL.md             # DSH 插件详情
cordis.patch.yml           # DSH bundle patch
config.example.json
```

---

## 7. 开发与测试

```bash
npm test          # node --test
npm run check     # 用 config.example.json 跑一次 config check
```

当前测试覆盖：

- 配置默认值/校验/优先级/未知字段；
- secrets 文件与环境变量、qB 凭据解析、非法名称拒绝；
- 脱敏：JSON Cookie、path 型 passkey、header、query、普通 URL 不误伤；
- 路径守卫 `..` 穿越、原子写；
- profile 加载/覆盖/非法 driver；
- NexusPHP 表单解析、枚举归一化、multipart 字段、搜索结果、错误页；
- ReelCore plan/submit 三步、status 投影、搜索映射、重签种下载；
- torrent 解析/文件清单/大小窗口/bencode 深度限制；
- `limits` 策略：`.torrent` 大小、单种内容、`private=1`、profile 覆盖；
- 台账原子写/损坏告警/导出/查重；
- HTTP POST 不重试、GET 重试；
- qBittorrent 登录/版本/`skip_checking` 加种/`waitForSeeding`；
- `publishSite`：dry-run、submit → 下载重签种 → qB 回种 → 台账；
- `doctor`：全部通过时不泄密、qB 登录失败时 fail；
- NexusPHP 错误页脱敏落盘到 `workDir/debug`；
- CLI `--version` / `config check` / `sites list` / `plan` / `publish` / 退出码；
- `make`：piece length 自动、`-p` 私有种子、参数校验；
- `prepare`：MediaInfo 脱敏、`-nostdin` 截图、`none` 本地路径 / `lsky` 外链；
- DSH `pt_*`：lossless JSON、无 `undefined`、passkey 不回显、`pt_submit` 默认 dry-run；
- pt-tools MCP：JSON/SSE、session 复用、token 脱敏、search/grab/organize 预览与执行、prepare --recognize、doctor 只读探活。

---

## 8. 路线图

### P0（完成）

- [x] 干净仓库骨架、MIT、`*.torrent` ignore
- [x] 配置系统、secrets、XDG 路径、JSON Schema
- [x] driver/profile 抽象 + NexusPHP / ReelCore 示例
- [x] 脱敏、POST 不重试、bencode 限制、台账
- [x] `doctor`（Node / 配置 / 凭据 / workDir / qB / mktorrent / ffmpeg / mediainfo / 站点）
- [x] `plan` / `publish` 单机闭环
- [x] qBittorrent `skip_checking` 回种
- [x] `limits` 强制：`.torrent` 大小 / 单种内容 / `private=1`
- [x] `make`（mktorrent）+ `prepare`（mediainfo + 截图 + 图床）
- [x] DSH 插件壳与 `pt_*` 工具
- [ ] 中文 README 完善 + 英文版

### P1.1（完成）

- [x] `integrations.ptTools` 可选 MCP 桥接（JSON/SSE、session、token 脱敏）
- [x] CLI `search` / `grab` / `organize`
- [x] `prepare --recognize` / `publish --organize`
- [x] `doctor` pt-tools 只读探活
- [x] DSH `pt_search` / `pt_grab` / `pt_organize`

### P1

- [ ] Chevereto / EasyImage / custom 图床
- [ ] Transmission 下载器
- [ ] relay 双机接力（rsync + 验活后删源）
- [ ] `init` 交互式向导、`--json`、日志级别
- [x] DSH 展示元数据（locale/icon/detail）

### P2

- [ ] Web UI（本地）
- [ ] watch folder / 定时扫描
- [ ] 多账号 / profile 市场 / 统计
- [ ] Docker 镜像

---

## 9. 免责声明

本工具只辅助向 PT 站提交种子与回种，不提供种子、影视资源或站点账号。发布内容、账号行为与合规由使用者负责；请遵守各站规则与当地法律。自动化发种是否被允许、候选/直发/跨站辅种规则，以各站原文为准。

## License

MIT
