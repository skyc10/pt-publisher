# plugin/

P0 下一步：DSH 插件壳，注册 `pt_plan` / `pt_submit` / `pt_flow` / `pt_seed` / `pt_status` / `pt_ledger` / `pt_doctor` 等工具。

核心逻辑全部在 `src/core` 与 `src/drivers`；插件壳只负责读配置、收参数、调用适配器、渲染结果，不放站点逻辑。
