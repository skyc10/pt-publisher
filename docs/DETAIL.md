# pt-publisher

单机优先的 PT 发种器：本机制种 → 准备素材 → 发布 → 下载站点重签种 → 本机 qBittorrent `skip_checking` 回种。

## 工具

| 工具 | 作用 |
|---|---|
| `pt_doctor` | 轻量只读自检：Node / 配置 / 凭据 / workDir / 工具链 / qB / 站点 |
| `pt_plan` | 只读预检：limits + 站点表单 + 请求序列 |
| `pt_submit` | `confirm=false` 只 plan；`confirm=true` 提交并回种 |
| `pt_make` | mktorrent 生成私有 v1 种子（默认 `-p`，piece length 自动） |
| `pt_prepare` | MediaInfo + 3 张截图；`imageHost=none` 返回本地路径，`lsky` 才上传 |
| `pt_scan` | 检查大小/分片/private/limits/passkey 是否存在（不返回 passkey） |
| `pt_ledger` | 本地台账 list / export / add / rm |
| `pt_status` | 站点状态（目前 ReelCore 支持，返回精简字段） |
| `pt_search` | pt-tools 搜索资源（只读） |
| `pt_grab` | pt-tools 推送下载；默认预览 |
| `pt_organize` | pt-tools 整理入库；默认预览 |

## 安全边界

- 所有工具出口做 lossless JSON（丢弃 `undefined`）+ `redact()`；
- 不回显 Cookie / API Key / passkey / qB 密码；
- `pt_submit` 默认不提交，必须显式 `confirm: true`；
- `.torrent` 不入库；错误页只写 `workDir/debug/` 且先脱敏；
- `limits` 强制 `.torrent` 大小、单种内容、`private=1`；
- pt-tools 桥接可选，未启用时零影响；token 只从 secrets 读，错误与日志经 `redact()`。

## 配置

默认读取 `~/.config/pt-publisher/config.json`；也可在插件行 `config.configPath` 指定。配置结构见仓库根 `config.example.json`。
