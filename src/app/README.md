# app/

已实现：

- `site.js`：`prepareSite`（读种子 + limits 策略 + 站点上下文）、`planSite`（只读预检）、`publishSite`（submit → 下载重签种 → qB `skip_checking` 回种 → 台账）。
- `prepare.js`：`prepareRelease`（MediaInfo 脱敏 + 3 张截图 + 可选图床上传 + `recognize` 预填）。
- `organize.js`：发布/回种成功后的可选 pt-tools 整理；失败不影响发布状态。

当前可用命令：`pt-publisher plan` / `publish` / `prepare`；制种在 `src/media/mktorrent.js`（CLI `make`）。

下一步：多站 `flow`（查重 → 缺就发 / 有就辅种）。
