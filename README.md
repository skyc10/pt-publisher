# pt-publisher

一个「单机优先」的 PT 发种器：**本机制种 → 准备素材 → 发布 → 下载站点重签种 → 本机 qBittorrent 回种**。

目标是把发种从「每次写脚本」变成一条可重复的命令；站点通过 **driver + profile** 接入，不把任何一家 PT 站写死。CLI 与 DSH 插件共用同一套核心。

> 当前版本：**v0.1 骨架**。已完成配置系统、secrets、站点 profile/driver 抽象、脱敏与 HTTP 安全策略；`doctor` / `plan` / `publish` / qB 回种会在 P0 后续步骤接入（见文末路线图）。
>
> License：MIT。包名 `@yourname/pt-publisher` 是占位 scope，发布 npm 前再改；当前 `private: true` 防止误发布。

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
| `doctor` / `plan` / `publish` / qB 回种 / DSH 插件壳 | ⏳ P0 下一步 |

---

## 2. 快速开始

要求：Node.js >= 20。

```bash
git clone <your-repo-url> pt-publisher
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
  "media": {
    "ffmpeg": "ffmpeg",
    "ffprobe": "ffprobe",
    "mediainfo": "mediainfo",
    "mktorrent": "mktorrent",
    "screenshots": 3,
    "width": 1920
  },
  "limits": { "minIntervalMs": 60000, "maxBatch": 5 },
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
| `imageHost.type` | `none`（默认，手填外链）或 `lsky` |
| `limits.minIntervalMs` | 站点之间的最小间隔（后续 flow 强制执行） |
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
- 隐藏字段（`form_token` / `csrf_token` / `takeupload`）由 driver 自动回放，不需要逐站写代码。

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
  core/                    # config / secrets / paths / redact / http / torrent / ledger / match
  drivers/                 # profile 加载 + reelcore / nexusphp 驱动 + 站点上下文
  app/                     # flow / publish / seed（P0 下一步）
  plugin/                  # DSH 插件壳（P0 下一步）
profiles/                  # 通用示例 profile（不含真实站点）
schema/                    # config JSON Schema
test/                      # node:test 单元测试
test-support/              # 测试辅助（bencode 编码器、临时目录）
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
- 台账原子写/损坏告警/导出/查重；
- HTTP POST 不重试、GET 重试；
- CLI `--version` / `config check` / `sites list` / 退出码。

---

## 8. 路线图

### P0（进行中）

- [x] 干净仓库骨架、MIT、`*.torrent` ignore
- [x] 配置系统、secrets、XDG 路径、JSON Schema
- [x] driver/profile 抽象 + NexusPHP / ReelCore 示例
- [x] 脱敏、POST 不重试、bencode 限制、台账
- [ ] `doctor`（Node / config / secrets / qB / mktorrent / ffmpeg / mediainfo）
- [ ] `plan` / `publish` 单机闭环
- [ ] `make`（mktorrent）+ `prepare`（mediainfo + 截图 + 图床）
- [ ] qBittorrent `skip_checking` 回种
- [ ] DSH 插件壳与 `pt_*` 工具
- [ ] 中文 README 完善 + 英文版

### P1

- [ ] Chevereto / EasyImage / custom 图床
- [ ] Transmission 下载器
- [ ] relay 双机接力（rsync + 验活后删源）
- [ ] `init` 交互式向导、`--json`、日志级别
- [ ] DSH 展示元数据（locale/icon/detail）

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
