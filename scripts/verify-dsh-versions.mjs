// 验证插件依赖的 @deepseek-ai/dsh-settings，在「所有已发布且 >= 本插件下限」的版本上
// 设置 API 表面落在插件支持的**两代**之一，且每一代的签名都没变。
//
// 背景（两次真实断裂）：
//   1. DSH 0.1.2-alpha 删除了顶层导出 installSettingsSection，改由注入服务的
//      ctx.settings.installSection(owner, ns, schema, entry, hooks) 承载；
//   2. DSH 0.1.7-alpha.1 又把 installSection 整个删除，改成「Config 里 .volatile()
//      标出可热改字段 + SettingsForms 按 schema 投影表单」，并以 profile 条目 id
//      而非命名空间寻址。0.2.0 插件因此在新宿主上配置页直接失效。
//
// 所以本脚本不再假设「所有版本同一套 API」，而是按世代分别核对：
//   - install-section（>=0.1.2-alpha.2，<0.1.7）：必须有 installSection(5 参) 与 register(3 参)
//   - volatile-config（>=0.1.7）：必须有 configure(presentation, owner)、describe(options)、
//     mutate(ns, ops, expectedRevision)、volatileForm 投影，且 installSection 必须已移除
// 任一版本不属于任何世代、或世代内签名不符 → 非零退出，提示这条新断裂线。
//
// 运行：node scripts/verify-dsh-versions.mjs   （需能访问 registry.npmjs.org 与 unpkg.com）
// 退出码：0 = 全部落在已知世代且签名一致；1 = 有版本不匹配；2 = 无法获取版本列表（如离线）

const PKG = '@deepseek-ai/dsh-settings'
// 本插件支持的最低 dsh-settings 版本：移除顶层 installSettingsSection 的首个已发布版本。
const FLOOR = '0.1.2-alpha.2'
// 世代分界：installSection 被删除、volatile 配置上位的首个已发布版本。
const VOLATILE_GEN_FLOOR = '0.1.7-alpha.1'
// 必须显式覆盖的版本：即便 registry 列表将来变化，也强制核对它们；缺一个即非零退出。
// 0.1.6-alpha.2 = 旧世代最后一个真机验证版本；
// 0.1.7-rc.2 = 新世代首个 rc 线的最后一个；0.2.0-rc.2 = 本机实际在跑的版本；
// 0.2.2-rc.1 = 当前 next 线的最后一个。
const REQUIRED_VERSIONS = ['0.1.6-alpha.2', '0.1.7-rc.2', '0.2.0-rc.2', '0.2.2-rc.1']

// ---- 最小 semver 比较，仅覆盖本场景（0.1.x / 0.2.x 预发布） ----
function parse(v) {
  const m = v.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/)
  if (!m) throw new Error('无法解析版本: ' + v)
  const pre = m[4]
    ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p))
    : null
  return { major: +m[1], minor: +m[2], patch: +m[3], pre }
}
function cmp(a, b) {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  if (a.pre === null && b.pre === null) return 0
  if (a.pre === null) return 1
  if (b.pre === null) return -1
  const n = Math.max(a.pre.length, b.pre.length)
  for (let i = 0; i < n; i++) {
    const x = a.pre[i]
    const y = b.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (typeof x === 'number' && typeof y === 'number') {
      if (x !== y) return x - y
    } else if (typeof x === 'number') return -1
    else if (typeof y === 'number') return 1
    else if (x !== y) return x < y ? -1 : 1
  }
  return 0
}
const gte = (v, floor) => cmp(parse(v), parse(floor)) >= 0

async function fetchText(url, attempts = 3) {
  let lastError
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.text()
    } catch (e) {
      lastError = e
      // unpkg / registry 偶发超时与 5xx 一律重试；网络抖动不该被当成「接口改了」
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 500 * (i + 1)))
    }
  }
  throw lastError
}

/**
 * 旧世代：0.1.2-alpha.2 ~ 0.1.6.x
 * 依赖 installSection 注册命名空间；移除旧顶层导出同样是前提。
 */
function checkInstallSection(src) {
  const checks = {
    // 顶层旧导出必须已移除
    oldRemoved: !/installSettingsSection/.test(src),
    // 命名空间辅助已移除（改为字面量字符串）
    nsRemoved: !/settingsNamespace/.test(src),
    installSection: /installSection\s*\(/.test(src),
    sigInstallSection: /installSection\s*\(\s*owner\s*,\s*ns\s*,\s*schema\s*,\s*entry\s*,\s*hooks\s*\)/.test(src),
    register: /register\s*\(\s*ns\s*,\s*schema\s*,\s*options\s*\)/.test(src),
  }
  return { checks, ok: Object.values(checks).every(Boolean) }
}

/**
 * 新世代：0.1.7-alpha.1 起（含 0.2.x）
 * installSection 必须已删除；插件靠 describe/mutate 读写、configure 声明页面策略，
 * 表单来自 volatileForm 的 volatile 字段投影。
 */
function checkVolatileConfig(src) {
  const checks = {
    // 断裂点：installSection 必须不存在，否则说明世代判断错了
    installSectionGone: !/installSection\s*\(/.test(src),
    // 签名：configure(presentation, owner = this.ctx.fiber)，owner 带默认值
    configure: /configure\s*\(\s*presentation\s*,\s*owner\b/.test(src),
    describe: /describe\s*\(\s*options\s*\)/.test(src),
    mutate: /mutate\s*\(\s*ns\s*,\s*ops\s*,\s*expectedRevision\s*\)/.test(src),
    // 表单只投影 volatile 字段，这是插件标 .volatile() 的依据
    volatileForm: /function volatileForm\s*\(/.test(src),
    // 条目 id 寻址：describe 的 ns 来自 entry.options.id
    entryId: /entry\.options\.id/.test(src),
  }
  return { checks, ok: Object.values(checks).every(Boolean) }
}

function classify(version) {
  return gte(version, VOLATILE_GEN_FLOOR) ? 'volatile-config' : 'install-section'
}

async function main() {
  let versions
  try {
    const reg = JSON.parse(await fetchText(`https://registry.npmjs.org/${PKG}`))
    versions = Object.keys(reg.versions)
  } catch (e) {
    console.error(`无法获取 ${PKG} 的已发布版本列表（可能离线）：${e.message}`)
    process.exit(2)
  }

  const published = new Set(versions)
  const missingRequired = REQUIRED_VERSIONS.filter((v) => !published.has(v))
  if (missingRequired.length > 0) {
    console.error(
      `✗ 以下必须核对的版本在 registry 中不存在（可能未发布或已下架）：${missingRequired.join(', ')}`,
    )
    process.exit(1)
  }

  const requiredSet = new Set(REQUIRED_VERSIONS)
  const targets = versions
    .filter((v) => gte(v, FLOOR) || requiredSet.has(v))
    .sort((a, b) => cmp(parse(a), parse(b)))
  if (targets.length === 0) {
    console.error(`未找到 >= ${FLOOR} 的已发布版本。`)
    process.exit(2)
  }

  console.log(
    `核对 ${PKG} 在 >= ${FLOOR} 的全部 ${targets.length} 个已发布版本上的设置 API 表面`,
  )
  console.log(`世代分界 ${VOLATILE_GEN_FLOOR}：之前用 installSection，之后用 volatile 配置\n`)

  const rows = []
  let failures = 0
  let unreachable = 0
  for (const v of targets) {
    const generation = classify(v)
    let src
    try {
      src = await fetchText(`https://unpkg.com/${PKG}@${v}/lib/index.js`)
    } catch (e) {
      rows.push({ v, generation, ok: false, unreachable: true, reason: `拉取失败: ${e.message}` })
      failures++
      unreachable++
      continue
    }

    const result = generation === 'install-section' ? checkInstallSection(src) : checkVolatileConfig(src)
    if (!result.ok) failures++
    rows.push({ v, generation, ok: result.ok, checks: result.checks })
  }

  // 按世代分组打印，断裂一眼可见
  for (const generation of ['install-section', 'volatile-config']) {
    const group = rows.filter((r) => r.generation === generation)
    if (group.length === 0) continue
    const first = group[0].checks ? Object.keys(group[0].checks) : []
    console.log(`── ${generation}（${group.length} 个版本）`)
    console.log('version'.padEnd(22), ...first.map((k) => k.padEnd(20)), 'verdict')
    for (const r of group) {
      const cells = first.map((k) => String(r.checks?.[k] ?? false).padEnd(20))
      console.log(r.v.padEnd(22), ...cells, r.ok ? 'OK' : `FAIL${r.reason ? ` (${r.reason})` : ''}`)
    }
    console.log('')
  }

  if (failures > 0) {
    // 全部失败都是「拉不到产物」→ 结论不确定（网络），不能据此判定不兼容，
    // 否则 CI 会因偶发 5xx 误报；退出码 2 与「离线」同义。
    if (unreachable === failures) {
      console.error(
        `\n? ${failures} 个版本拉取失败（重试 3 次仍不通），本次结论不确定：` +
          '网络原因，不能据此判定接口变更。请稍后重跑。',
      )
      process.exit(2)
    }
    console.error(
      `✗ ${failures} 个版本不匹配预期（其中 ${unreachable} 个是拉取失败）。` +
        'DSH 又改了 settings API（或某版本落进了未知世代），需在 detectSettingsApi 里补新一代分支、' +
        '或收窄版本上限后再发版。',
    )
    process.exit(1)
  }
  console.log(
    `✓ 全部 ${rows.length} 个已发布版本都落在已知世代内，且世代内签名一致：` +
      '旧世代 installSection(owner, ns, schema, entry, hooks)，新世代 configure/describe/mutate + volatile 表单。',
  )
  console.log(`必检版本 ${REQUIRED_VERSIONS.join(', ')} 已覆盖且一致。`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
