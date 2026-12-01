# Changelog

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## 0.2.1 - 2026-11-05

### 修复
- **兼容 DSH 0.1.7-alpha.1 起（含 0.2.x）的 settings 新接口**。该版本删除了
  `ctx.settings.installSection`，改为「`Config` 里 `.volatile()` 标出可热改字段 +
  `SettingsForms` 按 schema 投影表单」，并按 profile 条目 id 而非命名空间寻址。
  0.2.0 在新宿主上的表现是：注入回调抛 `sctx.settings.installSection is not a function`，
  设置页读配置返回 `namespace-unregistered`，界面完全无法改 MCP 配置（MCP 本身仍按
  组合层配置挂载）。本机实测运行的正是 `dsh 0.2.0-rc.2` / `dsh-settings 0.2.0-rc.2`。
- **`servers` 字段标记为 volatile**，否则 0.1.7+ 的自动表单根本不会投影出本插件的配置。
- **修复 volatile 字段的读取陷阱**：volatile 字段解析结果是 `Object.freeze({ get })`
  而非透明代理，直接 `Object.keys()` 只能拿到 `['get']`，会让服务清单静默变成「0 个服务」。
  新增 `unwrapVolatile()`，所有配置读取（对账、状态推导、工具归组）都先解包。

### 新增
- `detectSettingsApi()`：按能力探测 settings 接口世代（`install-section` / `volatile-config` / `unknown`），
  未知接口只告警降级，不再让插件加载失败。
- 新世代下 `settings.configure({ auto: false }, ctx.fiber)` 声明自带页面，
  并监听 `loader/volatile-update` 重新对账（配置指纹判重，无关变更不重连 MCP）。
- 桥路由不再写死命名空间：`locateDescriptor()` 按运行时条目 id（`ctx.fiber.entry.options.id`）
  定位描述符，以命名空间常量与 `wall-mcp-manager` 后缀兜底；`mutate` 用解析出的真实 ns。
- `scripts/verify-dsh-versions.mjs` 改为**按世代分组核对**：旧世代校验 `installSection(5 参)` /
  `register(3 参)`，新世代校验 `configure` / `describe` / `mutate` / `volatileForm` / 条目 id 寻址，
  并要求两代互斥。必检版本增至 `0.1.6-alpha.2`、`0.1.7-rc.2`、`0.2.0-rc.2`、`0.2.2-rc.1`。
- 新增 `tests/settings-compat.test.mjs`（13 项），`inventory` 增 5 项 volatile 解包用例，
  单测总数 55 → 73，全过。

### 变更
- 运行时依赖 `@deepseek-ai/schemastery` 由 `^3.18.1` 提升到 `~3.18.4`（`.`volatile()` 自 3.18.4 起提供，
  与 DSH 0.2.x 自带的 3.18.4 对齐）。
- `dsh.compatibility` 增加 `settingsApiGenerations` 与 `staticallyVerifiedVersions`，
  区分「真机验证」与「静态核对」。此后持续复验：新世代已真机跑过 `0.2.0-rc.2` 与
  `0.2.2-rc.5`（设置页读写全通），静态核对扩展到全部 39 个已发布版本（旧世代 13 +
  新世代 26，最新 `0.2.3-alpha.3`）。

### 文档
- README「DSH 版本兼容」补两代接口对照表与「该装哪个版本」选择指引；补充宿主 Node
  门槛说明（DSH CLI `0.2.2-rc.1` 起 Node ≥ 24.9.0、`0.2.3-alpha` 起 `^24.22.3 || >=26.13.1`，
  与本插件 Node ≥ 20 的要求相互独立）。
- 明确发布状态：npm 上的 `0.2.0` 在新世代 DSH 下设置页失效，0.1.7+/0.2.x 用户必须升级到
  0.2.1；旧版 DSH（≤0.1.1-rc.2）继续锁定 0.1.0。

## 0.2.0 - 2026-09-19

### 破坏性变更
- **MCP 默认不启动（opt-in）**：`servers.<name>.enabled` 默认值由 `true` 改为 `false`。
  安装后不再自动拉起配置中的全部 MCP，需在设置界面勾选「启动」或在配置里显式
  `enabled: true` 才挂载。升级后原有服务如未显式声明 `enabled: true`，将保持停止状态
  （配置保留，不会丢失）。

### 新增
- 设置界面每个 MCP 增加「启动」复选框，勾选即挂载、取消即卸载，热生效。
- `package.json` 的 `dsh.compatibility` 增加 `verifiedDshVersions`（真机加载验证）：
  `0.1.2-alpha.2`（兼容下限）、`0.1.5-rc.2`（latest 稳定线）、`0.1.6-alpha.2`（alpha 线），
  并附 `verifiedRange` 说明 `>=0.1.2-alpha.2` 全部已发布版本经静态 API 核对一致。
- `scripts/verify-dsh-versions.mjs`：静态核对各已发布 DSH 版本的设置 API 签名，
  任一不一致即非零退出。
- `prepublishOnly` 发布前钩子：依次运行单元测试与 DSH 版本校验，任一失败即中止发布。
- GitHub Actions CI（Node 20/22 × ubuntu/windows）：push / PR 自动跑单测与版本校验。
- README 增加「权限、依赖与安全边界」一节。

### 修复
- 修复取消勾选后再次勾选时，界面在约数秒对账窗口内误显示「未挂载 / 未启动」的问题：
  服务状态改为依据当前配置实时推导，已启用但尚未挂载时显示「启动中」，仅真实挂载失败
  才标红「启动失败」。

## 0.1.0

- 初始版本：集中管理 MCP 服务配置，按实例配置指纹对账（增/改/删/不动），
  通过回环配置桥在设置界面展示挂载状态与工具契约。
- 支持旧版 DSH（≤ 0.1.1-rc.2，顶层 `installSettingsSection` 接口）。
  **0.2.0 起不再支持该版本线**，旧版 DSH 请锁定 `@sduwall/dsh-wall-mcp-manager@0.1.0`。
