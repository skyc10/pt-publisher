# plugin/

DSH 插件壳已实现：

- `index.js`：`apply(ctx, config)` 注册工具；`inject = ['tools']`。
- `tools.js`：11 个 `pt_*` 工具（doctor / plan / submit / make / prepare / scan / ledger / status / search / grab / organize）。
- 所有工具出口 `toJson(redact(...))`，保证 lossless JSON 且不泄密。

安装：Plugin Manager → Add plugin 选择仓库目录（或 `plugin_manager install_bundle`）。配置默认读 `~/.config/pt-publisher/config.json`，也可在插件行 `config.configPath` 覆盖。
