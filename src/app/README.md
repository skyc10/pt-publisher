# app/

已实现：

- `site.js`：`prepareSite`（读种子 + limits 策略 + 站点上下文）、`planSite`（只读预检）、`publishSite`（submit → 下载重签种 → qB `skip_checking` 回种 → 台账）。

下一步：

- `make`（mktorrent 制种）
- `prepare`（mediainfo + 截图 + 图床）
- `flow`（多站查重 → 缺就发 / 有就辅种）

当前可用的单站闭环命令：`pt-publisher plan` / `pt-publisher publish`。
