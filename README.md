# @sduwall/dsh-wall-mcp-manager

DSH（DeepSeek Harness）插件：集中管理 MCP 服务配置，并展示每个服务提供的工具、
调用参数与返回契约。

- **插件类型**：Cordis Bundle（npm 包）
- **依赖**：`@deepseek-ai/cordis`、`@deepseek-ai/cordis-plugin-loader`、
  `@deepseek-ai/dsh-mcp-client`、`@deepseek-ai/dsh-settings`、`@deepseek-ai/dsh-tools`
  （peer，由 DSH 运行时提供）、`@deepseek-ai/schemastery`
- **运行环境**：Node.js ≥ 20（DSH 内置 Node ≥ 22）
- **硬依赖服务**：`loader`、`tools`（`inject: ['loader', 'tools']`）
- **可选服务**：`settings`（运行时改配置并热生效；缺失时按组合层配置工作）、
  `webServer`（设置界面的配置桥；缺失时仍照常挂载 MCP，只是没有界面）

## DSH 版本兼容

本插件 **0.2.1+ 同时支持两代 settings 接口**，覆盖 DSH `>=0.1.2-alpha`（对应
`@deepseek-ai/dsh-settings` ≥ `0.1.2-alpha.2`）。启动时用 `detectSettingsApi()` 探测宿主，
自动走对应分支：

| 世代 | dsh-settings 版本 | 插件依赖的接口 |
| --- | --- | --- |
| `install-section` | `0.1.2-alpha.2` ~ `0.1.6.x` | `ctx.settings.installSection(owner, ns, schema, entry, hooks)` 显式注册命名空间 |
| `volatile-config` | `0.1.7-alpha.1` 起（含 `0.2.x`） | `Config` 里 `.volatile()` 标出可热改字段 + `settings.configure({ auto: false })` + 监听 `loader/volatile-update` 重新对账；描述符按 profile **条目 id** 寻址 |

- **分界点是 0.1.7-alpha.1**：该版本删除了 `installSection`，0.2.0 插件因此在 0.1.7+/0.2.x
  上设置页直接失效（报 `sctx.settings.installSection is not a function`，界面显示
  `namespace-unregistered`）。0.2.1 已修。
- **旧版 DSH（≤ 0.1.1-rc.2）不兼容**：该版本线移除/重构了设置面板 API，旧插件一加载即报
  `does not provide an export named 'installSettingsSection'`。
- **真机验证过的版本**（`dsh.compatibility.verifiedDshVersions`）：`0.1.2-alpha.2`（兼容下限）、
  `0.1.5-rc.2`（旧稳定线）、`0.1.6-alpha.2`（旧 alpha 线）、`0.2.0-rc.2`、`0.2.2-rc.5`
  （新世代，已确认设置页读写链路正常）。
- **静态核对过的版本**（`dsh.compatibility.staticallyVerifiedVersions`）：`0.1.7-rc.2`、
  `0.2.0-rc.2`、`0.2.2-rc.1`、`0.2.3-alpha.3` 等全部 **39 个已发布版本**（旧世代 13 +
  新世代 26）均由脚本逐个比对接口形状并全绿，最新核对至 `0.2.3-alpha.3`（2026-11-28）。
- **校验方式**：`node scripts/verify-dsh-versions.mjs` 按世代分组核对全部已发布版本，
  任一版本落到未知世代、或世代内签名变化即非零退出。安装后可用 `npm run verify:dsh` 复检。
- **Node 版本提醒**（宿主自身门槛，非本插件要求）：本插件要求 Node ≥ 20；但 DSH CLI 从
  `0.2.2-rc.1` 起要求 Node ≥ 24.9.0，从 `0.2.3-alpha` 起进一步收紧到
  `^24.22.3 || >=26.13.1`。升级 CLI 到这些版本前需先升级 Node，否则安装期会因 engines
  不满足被拦（若未开启 `engine-strict` 可勉强运行，但不建议）。

如需在旧版 DSH（≤ 0.1.1-rc.2）上运行，请锁定 `@sduwall/dsh-wall-mcp-manager@0.1.0`。

## 它做什么

本插件**自己不实现 MCP 协议**，只做两件事：

1. **对账**：把配置里的服务清单收敛成一组 `@deepseek-ai/dsh-mcp-client` 实例
   （一个实例 = 一个 MCP 服务）——新增则挂载、改了则更新、删了则卸载、没变则一动不动；
2. **呈现**：通过回环配置桥把「配置 + 挂载状态 + 工具契约」交给设置界面。

为什么是对账而不是「全拆重建」：重建会让所有 MCP 重连一次。用户改一个服务的
备注文字，不该把另外五个的 stdio 子进程全杀掉重启。判定依据是**实例配置指纹**
（`toMcpConfig` 的输出序列化），因此只改 `description` 这类非 mcp-client 字段不触发重连。

## 工具命名与 serverName

MCP 工具在 DSH 里的公开名是 `mcp__<serverName>__<原始工具名>`。因此：

- `servers` 用**字典**而非数组，键即 `serverName`，让「重名」在数据结构上就不可能
  （`serverName` 在所有活动 mcp-client 实例之间必须唯一，重复会在挂载阶段抛错）；
- `serverName` 受 `[A-Za-z0-9_-]{1,32}` 约束（与 mcp-client 内部常量一致），
  非法名称在插件侧就被拦下并在界面显示原因，而不是只留一行日志；
- **改名等于换一个服务**：工具名会整体变化，模型侧的引用也随之改变。
  对账时先卸载不再需要的 `serverName`、再挂载新的，避免改名瞬间在唯一性检查上撞车。

界面按 `mcp__<serverName>__` **前缀**归组工具（最长前缀优先，正确区分 `fs` 与 `fs_ro`），
不反解析工具名——`publicToolName` 在需要字符替换或截断时会追加哈希，其源码明确
"the public name is never parsed to recover it"，但 `serverName` 段不会被改写。

## 配置

配置命名空间为 `dsh-wall-mcp-manager`（settings 命名空间只允许小写 kebab-case，
不带 npm scope），形如：

```yaml
dsh-wall-mcp-manager:
  servers:
    filesystem:
      enabled: true
      transport: stdio
      description: 本地文件访问
      command: npx
      args:
        - -y
        - '@modelcontextprotocol/server-filesystem'
        - D:/workspace
      env:
        LANG: zh_CN
      secretEnv:             # 凭据类环境变量；没有凭据就整段省略，不要写成 {}
        API_TOKEN: xxx
      cwd: ''
      toolCallTimeoutMs: 60000
      failOnStartupError: false
    weather:
      transport: streamable-http
      url: https://mcp.example.com/mcp
      headers:
        X-Trace: 'on'
      secretHeaders:         # 凭据类请求头
        Authorization: Bearer xxx
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `false` | 是否启动该 MCP；默认不启动，勾选界面「启动」才挂载（保留配置） |
| `transport` | `stdio` | `stdio`（本地子进程）或 `streamable-http`（远程 HTTP） |
| `description` | `''` | 备注，仅本界面展示，不传给 mcp-client |
| `command` | `''` | **stdio 必填**：启动命令 |
| `args` | `[]` | stdio：命令参数，**逐项填写**（不会按空格拆分） |
| `env` | `{}` | stdio：环境变量（明文，可在界面查看） |
| `secretEnv` | 无 | stdio：凭据类环境变量，`role('secret')`，**永不出网** |
| `cwd` | `''` | stdio：工作目录，留空继承 DSH 进程 |
| `url` | `''` | **streamable-http 必填**：服务地址 |
| `headers` | `{}` | streamable-http：请求头（明文，可在界面查看） |
| `secretHeaders` | 无 | streamable-http：凭据类请求头，`role('secret')`，**永不出网** |
| `toolCallTimeoutMs` | `60000` | 工具调用超时（毫秒，≥1000） |
| `failOnStartupError` | `false` | 启动失败是否让该实例整体失败 |

`secretEnv` / `secretHeaders` 在挂载时被合并进 `env` / `headers`（同名以凭据为准）——
对 mcp-client 而言它们和普通环境变量、普通请求头没有区别，拆成两个字段只是因为
明文项要能在界面查看编辑，而凭据项必须只写不读，两者需要不同的 role。

两个凭据字段**没有默认值**（显式 `.default(undefined)`）：界面判断「已配置 / 未配置」
依据的是脱敏视图里的 `set` 标记，而它按「值是否为 `undefined`」判定；schemastery 会给
每个 dict 无条件补上 `{}` 默认值，若不压回 `undefined`，从没填过的凭据槽位也会显示
「已配置」。因此手写 yaml 时**不要**写 `secretEnv: {}`，没有凭据就整段省略。

### 为什么不照抄 mcp-client 的 Schema

mcp-client 自身的 `Config` 是 `z.union([stdio, streamable-http])`，但 settings 的
`redactSecrets` 只穿透 object / dict / array 三种容器，遇到 union 会**原样返回整棵子树**
（其源码注释明确 "a secret buried inside a union branch is not reachable and must not be
modeled that way"）。若按 union 建模，凭据就会随 `describe` 原文出网。

因此这里用**扁平 object + `transport` 判别字段**，挂载时再由 `toMcpConfig` 按分支重新
组装出合法的实例配置——只输出该分支该有的字段，多带一个别分支字段会被 union 直接拒绝。

### 半成品不影响其他服务

「填了一半的服务」在配置界面里是常态。校验失败（缺 `command`、名称非法、
`transport` 不支持）只让该项被跳过并在界面标出原因，不会让整份配置或其他服务失效。
单个服务挂载失败（命令不存在、远端不可达）同样只记为该项的失败，绝不外溢成插件整体卸载。

## 设置界面

插件注册了 `settings.section` 一级页面「MCP 服务」。界面由浏览器端 bundle
（`lib/client.js`）渲染，通过宿主自建的回环配置桥读写：

| 路由（均为 POST） | 用途 |
| --- | --- |
| `/api/dsh-wall-mcp-manager/describe` | 脱敏配置视图（含 `revision` 与 schema） |
| `/api/dsh-wall-mcp-manager/mutate` | 按 `{ ops, expectedRevision }` 精确改字段 |
| `/api/dsh-wall-mcp-manager/servers` | 每个服务的挂载状态（fiber 相位 / 跳过原因 / 失败原因） |
| `/api/dsh-wall-mcp-manager/tools` | 按服务归组的工具清单，含参数与拆包后的返回 schema |

- **只接受本机回环来源**（`127.0.0.1` / `::1` / `::ffff:127.*`）。该桥能写入 MCP 的
  启动命令与凭据，权限等价于「在宿主上执行任意进程」；DSH 的 webserver 允许绑定
  `0.0.0.0`，那种部署下不做来源校验等于把远程命令执行接口暴露到整个网段。
- **凭据永不出网**：`describe` 走 `redactSecrets: true`，整字典标 secret 后连键名都不返回，
  界面只能显示「已配置 / 未配置」。凭据框**留空保存表示不修改**，这是既支持修改又不
  回传原文的唯一语义；要清除请点「清除凭据」。
- **删除需二次确认**：点「删除」只置位待确认，界面就地展开确认条，说明将断开的连接、
  移除的工具数，以及凭据会被一并清除且无法恢复；再点「确认删除」才真正写入 `unset`。
  凭据从不回显，误删一次只能重新去拿密钥，这类不可逆操作不能一键完成。
- 写入按字段 `set` / `unset`（不整体替换），带 `revision` 乐观锁。整体替换会把浏览器
  从未见过的 `secretEnv` / `secretHeaders` 一并抹掉；乐观锁则保证手改 yaml 与界面并发
  修改不会互相覆盖。校验失败与修订冲突返回 `ok:false`，界面保留草稿供修正。
- `/servers` 与 `/tools` 读的是运行时事实，**不依赖 settings 服务**，headless 之外的
  只读展示也可用。未提供数据源钩子时这两条路由干脆不注册（宁可 404 也不回假数据）。
- 工具卡片展示调用参数与返回契约。mcp-client 给每个工具的返回 schema 套了固定包装
  `{ content, structuredContent }`，界面会拆包：声明了 `outputSchema` 的工具展示其真实
  结构化字段，只返回文本块的工具明确说明。无法逐字段展开的形态（union / `$ref`）一律
  回落到「查看原始 Schema」，不猜、不编造字段。
- 「其他来源的 MCP 工具」区块列出带 `mcp__` 前缀但不属于本插件配置的工具（例如部署
  配置里直接挂载的 mcp-client 实例），只能查看契约，不能在此修改其配置。

> 限制：界面依赖本机浏览器访问 DSH 的 Web 服务（回环校验）。通过远程地址访问 GUI 时
> 无法读写配置，DSH 0.1.6 及更早请改用 `$DSH_HOME/settings.yaml`；0.1.7+ / 0.2.x 起
> settings.yaml 会被一次性导入 profile 配置，请改 profile 的 patch 层（`cordis.patch.yml`）。
>
> DSH 官方「插件配置」页只渲染 `dsh-host-apiproxy` 中 `WEB_SETTINGS_NAMESPACES` 白名单
> 内的命名空间，该白名单是包内硬编码常量，仓库外插件无法挂进去；本插件因此走自建
> 路由桥接，并在设置页里完成同样的 Schema 校验与热生效。

## 热生效

保存配置后立即对账，无需重启 DSH：新增即时连接、修改重连该服务、删除断开连接。
连续保存被串行化处理，避免 create / remove 交叉。

注意**配置与运行时的时序不同**：配置是保存即定，而 MCP 连接与工具注册要等子进程或
远端握手完成。保存后界面会短轮询运行状态（约 8 秒），把提示从「正在连接…」推进到
「已连接，注册 N 个工具」或具体失败原因，不需要手动刷新。

提示到达终态后 10 秒自动消失，**计时从拿到连接结果那一刻起算**，不是从点保存起算——
握手可能耗时数秒，从点击起算会让提示在结果出来之前就消失。进行中的提示不计时也不
可关闭，否则这次连接的结论就再也看不到了。多条提示按「服务 / 操作」归并排队共存：
同一个服务的轮询文案原地改写（不会 8 秒堆出十几条），不同来源的提示各占一行。

状态徽章分两级，因为 **fiber 的「运行中」不等于 MCP 已连上**：mcp-client 在
`failOnStartupError: false`（本插件默认）下，握手失败也不会让实例失败，而是在后台按
指数退避重连。所以徽章只在**该服务注册出工具**时才显示「已连接」，实例活着但握手
未成时显示「未连接」。此时反复点「刷新状态」会一直得到同样的结果——那不是刷新失效，
而是连接确实没建立，失败原因见 DSH 日志。

配置分三层解析（后者覆盖前者）：Schema 默认值 → cordis 组合层（`cordis.patch.yml`）→
`settings.yaml` 用户层。组合层适合部署级默认值，用户层适合随时可能变动的服务与凭据。

## 权限、依赖与安全边界

上架/安装前请先看清本插件的能力边界（便于插件市场与使用者做安全评估）：

| 维度 | 说明 |
| --- | --- |
| **运行时依赖** | 仅 `@deepseek-ai/schemastery`（运行时依赖）；Cordis / mcp-client / dsh-settings / dsh-tools 均为 **peer**，由 DSH 运行时提供，插件不自带宿主包。无构建步骤，`lib/client.js` 为已提交的浏览器 bundle。 |
| **命令执行** | **可拉起本地子进程**——这是 stdio 类型 MCP 的工作方式（按配置执行 `command` + `args`）。命令来源仅限本插件配置，等价于「在宿主上以 DSH 身份执行进程」。出厂 `servers` 为空，安装本身不启动任何子进程。 |
| **网络访问** | 本插件自身**不主动外联**；`streamable-http` 类型 MCP 会按配置连接用户填写的远程地址。配置桥仅监听**本机回环**（`127.0.0.1` / `::1`），拒绝非回环来源，避免 DSH 绑定 `0.0.0.0` 时把写接口暴露到网段。 |
| **文件访问** | 不读写用户文件系统；仅在宿主内存与 DSH settings 存储之间读写**自己的命名空间配置**。stdio MCP 子进程的文件权限继承 DSH 进程，由对应 MCP 自行决定。 |
| **凭据处理** | `secretEnv` / `secretHeaders` 标记为 `role('secret')`，`describe` 走 `redactSecrets`，**凭据原文与键名永不出网**，界面只显示「已配置 / 未配置」；写入为只写字段，留空表示不修改。 |
| **系统/Profile 兼容** | Node.js ≥ 20（DSH 内置 ≥ 22）；DSH ≥ `0.1.2-alpha.2`（真机验证见 `package.json` 的 `dsh.compatibility.verifiedDshVersions`）。跨平台纯 JS，无原生模块。 |
| **生命周期脚本** | 包**不携带** `preinstall` / `install` / `postinstall` / `prepare` 脚本，安装期不执行任意代码。 |
| **许可证** | MIT。 |

## 安装

**该装哪个版本？** 取决于你的 DSH 版本——选错会导致设置页打不开：

| 你的 DSH / dsh-settings 版本 | 应装的插件版本 | 说明 |
| --- | --- | --- |
| `>=0.1.7-alpha.1`（含全部 `0.2.x`） | **0.2.1+** | 必须用 0.2.1；0.2.0 会因 `installSection` 被删而设置页失效 |
| `0.1.2-alpha.2` ~ `0.1.6.x` | 0.2.1（推荐）或 0.2.0 | 0.2.1 两代接口都支持，旧世代走 `installSection` |
| `<=0.1.1-rc.2`（旧顶层接口） | 0.1.0 | 0.2.0 起不再支持该版本线 |

**从 npm 安装（推荐）：**

```bash
dsh plugin --profile <profile> add @sduwall/dsh-wall-mcp-manager
```

**从 GitHub 安装（npm 未发布或想跟踪某个提交时；`dsh plugin` 转发给 pnpm，支持 git 源）：**

```bash
# 默认分支
dsh plugin --profile <profile> add github:sduwall/dsh-wall-mcp-manager

# 钉到某个 commit / tag / 分支（更可复现，便于审计）
dsh plugin --profile <profile> add github:sduwall/dsh-wall-mcp-manager#v0.2.0
```

> 本包不含 `prepare` / `install` 等生命周期脚本，且浏览器 bundle `lib/client.js` 已直接提交，
> 因此 git 源安装无需构建步骤。

本地源码目录安装亦可：`dsh plugin --profile <profile> add ./dsh-wall-mcp-manager`。

出厂默认 `servers` 为空，此时插件正常加载但不挂载任何 MCP，因此安装本身不会启动任何
子进程或对外请求。

部署级默认值请写在 profile 自己的 `cordis.patch.yml`
（`$DSH_HOME/profiles/<profile>/cordis.patch.yml`），而不是本包内的
`cordis.patch.yml`（后者属于 npm 包，升级会被覆盖）：

```yaml
- id: dsh-wall-mcp-manager
  config:
    servers:
      filesystem:
        transport: stdio
        command: npx
        args: ['-y', '@modelcontextprotocol/server-filesystem', 'D:/workspace']
```

> 注意：patch 会**整体替换**被命中行的 `config`，覆盖时要把需要的键全部写出。

运行时挂载 mcp-client 时引用的包名是一个字符串，静态配置检查（`verify-cordis-config`）
看不见它。插件因此导出 `MCP_PACKAGE` 常量，便于组合方把它声明为依赖。

## 开发与测试

```bash
npm test
# 等价于（共 73 项）
node tests/inventory.test.mjs && node tests/mcp-bridge.test.mjs \
  && node tests/client-bundle.test.mjs && node tests/settings-compat.test.mjs

npm run verify:dsh   # 核对全部已发布 dsh-settings 版本的两代 API 表面
```

测试直接运行文件（避免 `node --test` 在受限沙箱下的子进程限制）。
本地需让 `@deepseek-ai/cordis`、`@deepseek-ai/schemastery`、`@deepseek-ai/dsh-settings`
可解析（可将 `node_modules/@deepseek-ai` 目录联结到 DSH 安装自带的运行时）。

测试的意图：

- **纯函数测试**（`inventory.test.mjs`）：配置校验、mcp-client 配置翻译（联合分支多带
  字段会被拒绝）、挂载计划与指纹（算错会让每次保存都重连 MCP）、返回 schema 拆包、
  工具前缀归组（错了会把工具挂到别的服务名下）。
- **配置桥测试**（`mcp-bridge.test.mjs`）：凭据原文与键名都不出网、逐字段写入不抹掉
  界面从未见过的凭据、回环来源限制、多级 path、修订冲突拒绝、只读存储与 Schema 约束
  在桥上同样生效、settings 缺失时只读路由照常工作。用真实 settings 实现 + 内存路由表
  驱动，不绑定端口（被测对象是路由逻辑，`listen` 只会引入沙箱网络权限依赖）。
- **客户端 bundle 测试**（`client-bundle.test.mjs`）：在 VM 沙箱里执行浏览器 bundle，
  验证 `__ModuleLoader__` 握手 id、`inject`（缺了 `slots`，bundle 会在真实运行时 FAILED）、
  槽位注册，以及 `draftToOps` —— 那是界面改动翻成 mutate 操作的唯一出口，一旦它在
  凭据框留空时多写一个 `secretEnv`，宿主侧再怎么脱敏也救不回来。
- **settings 兼容测试**（`settings-compat.test.mjs`）：覆盖两代接口的探测与降级分支——
  `detectSettingsApi()` 对 `install-section` / `volatile-config` / 未知接口的判定，以及
  volatile 字段解包（`Object.freeze({get})` 直接 `Object.keys()` 只会拿到 `['get']`，不解包会让
  服务清单静默变空）。这是 0.2.1 兼容修复的回归防线。

## 目录结构

```
dsh-wall-mcp-manager/
├── package.json          # 插件包声明（dsh.bundle.patch → cordis.patch.yml，dsh.client → 浏览器 bundle）
├── cordis.patch.yml      # Bundle 配置入口（插件条目与默认配置，出厂 servers 为空）
├── lib/
│   └── client.js         # 浏览器端 bundle：设置界面「MCP 服务」页面（settings.section）
├── src/
│   ├── index.js          # Cordis 插件入口：Config Schema + 服务清单对账 + 两代 settings 接口探测
│   ├── inventory.js      # 纯函数层：配置校验与翻译、挂载计划与指纹、返回 schema 拆包、工具归组
│   └── mcp-bridge.js     # 回环配置桥路由：describe / mutate / servers / tools
├── scripts/
│   └── verify-dsh-versions.mjs  # 核对全部已发布 dsh-settings 版本的两代 API 表面
└── tests/                # 纯函数 + 配置桥（真实 settings）+ 客户端 bundle + settings 兼容测试
```

## 发布

本包以 scoped 包 `@sduwall/dsh-wall-mcp-manager` 发布到 npm 公共 registry。

```bash
npm config set registry https://registry.npmjs.org   # 镜像 registry 不能发布
npm login                                            # 需具备 @sduwall scope 的发布权限
npm pack --dry-run                                   # 核对 tarball 文件清单
npm publish                                          # publishConfig.access=public，scoped 包才不会被当作私有包
```

`prepublishOnly` 会在发布前依次运行单元测试（`npm test`）与 DSH 版本兼容性校验
（`npm run verify:dsh`，需联网访问 registry.npmjs.org / unpkg.com），任一不通过即中止发布。
推送代码到 GitHub 时则由 Actions CI（`.github/workflows/ci.yml`）在 Node 20/22 ×
ubuntu/windows 上自动跑同样的检查。

注意包内不带 scope 的三处标识是有意为之，改动会破坏兼容：settings 命名空间
`dsh-wall-mcp-manager`（只允许小写 kebab-case）、`cordis.patch.yml` 的 `id`、
配置桥路由前缀 `/api/dsh-wall-mcp-manager`。而
`cordis.patch.yml` 的 `name` 与 `lib/client.js` 的 `__ModuleLoader__.load({ id })`
必须与包名逐字符一致（含 scope），否则 patch 被静默跳过、bundle 注册失败。
