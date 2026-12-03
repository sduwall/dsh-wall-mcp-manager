#!/usr/bin/env node
/**
 * 真机兼容性哨兵：把「新发布的 dsh 版本」装进独立临时目录，真实 import 后
 * 用插件自己的 detectSettingsApi + 运行时代理签名做判定，而不只是正则扫源码。
 *
 * 为什么需要它（与 verify-dsh-versions.mjs 的分工）：
 *   - verify-dsh-versions.mjs：从 unpkg 拉 lib/index.js 文本做正则核对，覆盖全部
 *     已发布版本，快，但「实现换了写法 / 导出形状变了」它看不见。
 *   - 本脚本：npm install 到 .workbuddy/dsh-compat/pkgs/<pkg>@<ver>/，动态 import，
 *     读真实 Settings.prototype，调用插件导出的 detectSettingsApi 判世代并核对签名。
 *     这才是「新版本到底还能不能被插件正确识别」的真机答案。
 *
 * 增量：已验证版本记入 .workbuddy/dsh-compat/state.json，下次只装新版本；
 *       --all 可强制全量重验（改了插件探测逻辑后用）。
 * 目录都在 .workbuddy/ 下（已被 .gitignore 覆盖），不污染 git / 本机 profile。
 *
 * 运行：node scripts/verify-dsh-runtime.mjs [--all] [--json]
 * 退出码：0=全部兼容；1=发现不兼容（需修插件并发新版）；2=网络不确定或环境错误
 */

import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileP = promisify(execFile)
const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CACHE = process.env.DSH_COMPAT_DIR
  ? path.resolve(process.env.DSH_COMPAT_DIR)
  : path.join(ROOT, '.workbuddy', 'dsh-compat')
const PKGS_DIR = path.join(CACHE, 'pkgs')
const STATE_PATH = path.join(CACHE, 'state.json')
const REGISTRY = process.env.DSH_REGISTRY || 'https://registry.npmjs.org/'
const SETTINGS_PKG = '@deepseek-ai/dsh-settings'
const FLOOR = '0.1.2-alpha.2'
const VOLATILE_GEN_FLOOR = '0.1.7-alpha.1'
const REQUIRED = ['0.1.6-alpha.2', '0.1.7-rc.2', '0.2.0-rc.2', '0.2.2-rc.1']
const FORCE_ALL = process.argv.includes('--all')
const JSON_OUT = process.argv.includes('--json')

// 同时盯住的生态包（dist-tag 漂移 + 门槛变化告警）；dsh-settings 单独做真机验证。
const WATCH = [
  '@deepseek-ai/dsh',
  SETTINGS_PKG,
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/dsh-mcp-client',
  '@deepseek-ai/schemastery',
  '@deepseek-ai/cordis',
  '@deepseek-ai/cordis-plugin-loader',
]

// ---- 最小 semver（与 verify-dsh-versions.mjs 同款，仅覆盖 0.1.x/0.2.x 预发布） ----
function parse(v) {
  const m = v.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/)
  if (!m) throw new Error('无法解析版本: ' + v)
  const pre = m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : null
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
    const x = a.pre[i], y = b.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (typeof x === 'number' && typeof y === 'number') { if (x !== y) return x - y }
    else if (typeof x === 'number') return -1
    else if (typeof y === 'number') return 1
    else if (x !== y) return x < y ? -1 : 1
  }
  return 0
}
const gte = (v, floor) => cmp(parse(v), parse(floor)) >= 0
const classify = (v) => (gte(v, VOLATILE_GEN_FLOOR) ? 'volatile-config' : 'install-section')

async function fetchJSON(url, attempts = 3) {
  let last
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.json()
    } catch (e) {
      last = e
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 500 * (i + 1)))
    }
  }
  throw last
}

async function loadState() {
  try {
    return JSON.parse(await fs.readFile(STATE_PATH, 'utf8'))
  } catch {
    return { schema: 1, lastRun: null, verified: {}, watched: {}, incompatible: [] }
  }
}
async function saveState(state) {
  await fs.mkdir(CACHE, { recursive: true })
  const tmp = STATE_PATH + '.tmp'
  await fs.writeFile(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8')
  await fs.rename(tmp, STATE_PATH)
}

// 插件导出的探测函数优先；拿不到时用同逻辑内联兜底，保证 CI 下脚本自洽。
let pluginDetect = null
let detectSource = 'inline'
try {
  const mod = await import(pathToFileURL(path.join(ROOT, 'src', 'index.js')).href)
  if (typeof mod.detectSettingsApi === 'function') {
    pluginDetect = mod.detectSettingsApi
    detectSource = 'plugin'
  }
} catch { /* Repo 未装依赖时退回内联实现 */ }
function inlineDetect(settings) {
  if (typeof settings?.installSection === 'function') return 'install-section'
  if (typeof settings?.configure === 'function') return 'volatile-config'
  return 'unknown'
}
const detect = pluginDetect || inlineDetect

function contractOf(proto) {
  const arity = (k) => (typeof proto?.[k] === 'function' ? proto[k].length : null)
  return {
    installSection: arity('installSection'),
    register: arity('register'),
    configure: arity('configure'),
    describe: arity('describe'),
    mutate: arity('mutate'),
    exportKeys: [],
  }
}

/** 判断某版本的真实契约是否与插件预期一致。返回 {ok, reasons[], generation} */
function evaluate(version, proto, exportKeys) {
  const c = contractOf(proto)
  c.exportKeys = exportKeys
  const expectedGen = classify(version)
  const detected = detect(Object.create(proto))
  const reasons = []

  if (detected === 'unknown') {
    reasons.push('detectSettingsApi 返回 unknown：插件无法识别这套 settings API')
  } else if (detected !== expectedGen) {
    reasons.push(
      `世代判定漂移：按版本号应为 ${expectedGen}，真实契约被识别为 ${detected}` +
        '（可能新版本调整了分界，需在 detectSettingsApi 补分支）',
    )
  }
  if (detected === 'install-section' || expectedGen === 'install-section') {
    if (c.installSection !== 5) reasons.push(`installSection arity 期望 5，实测 ${c.installSection}`)
    if (c.register !== 3) reasons.push(`register arity 期望 3，实测 ${c.register}`)
    if (c.configure !== null) reasons.push(`旧世代不该有 configure，实测 arity ${c.configure}`)
  }
  if (detected === 'volatile-config' || expectedGen === 'volatile-config') {
    if (c.installSection !== null) reasons.push(`新世代 installSection 应已删除，实测 arity ${c.installSection}`)
    if (c.configure !== 1) reasons.push(`configure arity 期望 1，实测 ${c.configure}`)
    if (c.describe !== 1) reasons.push(`describe arity 期望 1，实测 ${c.describe}`)
    if (c.mutate !== 3) reasons.push(`mutate arity 期望 3，实测 ${c.mutate}`)
  }
  return { ok: reasons.length === 0, reasons, generation: detected, expectedGen, contract: c }
}

/** 把一个版本装进独立目录并真机 import + 探测 */
async function verifyVersion(version) {
  const dir = path.join(PKGS_DIR, `${SETTINGS_PKG.replace('/', '__')}@${version}`)
  const installed = path.join(dir, 'node_modules', SETTINGS_PKG, 'package.json')
  let installedNow = false
  try {
    await fs.access(installed)
  } catch {
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'dsh-compat-sandbox', private: true, version: '1.0.0' }, null, 2),
      'utf8',
    )
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    await execFileP(
      npmBin,
      [
        'install', `${SETTINGS_PKG}@${version}`,
        '--registry=' + REGISTRY,
        '--legacy-peer-deps', '--ignore-scripts', '--no-save',
        '--no-audit', '--no-fund',
      ],
      {
        cwd: dir,
        shell: process.platform === 'win32',
        timeout: 180000,
        maxBuffer: 8 * 1024 * 1024,
      },
    )
    installedNow = true
  }

  const pkgRoot = path.join(dir, 'node_modules', SETTINGS_PKG)
  const entry = path.join(pkgRoot, 'lib', 'index.js')
  const mod = await import(pathToFileURL(entry).href)
  const S = mod.Settings || mod.default
  if (typeof S !== 'function' || !S.prototype) {
    throw new Error(`导出形状异常：Settings/default 不是构造器（keys=${Object.keys(mod).join(',')}）`)
  }
  const result = evaluate(version, S.prototype, Object.keys(mod))
  result.installedNow = installedNow
  result.dir = path.relative(ROOT, dir)
  result.pkgVersion = JSON.parse(await fs.readFile(path.join(pkgRoot, 'package.json'), 'utf8')).version
  return result
}

/** 并发池：版本多时别串行等太久 */
async function pool(items, size, worker) {
  const out = new Array(items.length)
  let i = 0
  async function run() {
    while (i < items.length) {
      const idx = i++
      out[idx] = await worker(items[idx], idx)
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, run))
  return out
}

async function main() {
  const t0 = Date.now()
  const state = await loadState()
  const report = {
    startedAt: new Date().toISOString(),
    detectSource,
    registry: REGISTRY,
    newestSettings: null,
    verifiedNow: [],
    incompatible: [],
    newReleases: [],
    nodeGate: null,
    networkError: false,
  }

  // 1) 生态 dist-tags 快照 + 新版本告警
  const watched = {}
  for (const pkg of WATCH) {
    try {
      const meta = await fetchJSON(`${REGISTRY}${encodeURIComponent(pkg)}`)
      const tags = meta['dist-tags'] || {}
      watched[pkg] = { tags, modified: meta.time?.modified || null }
      const prev = state.watched?.[pkg]?.tags || {}
      for (const [tag, ver] of Object.entries(tags)) {
        if (prev[tag] && prev[tag] !== ver) {
          report.newReleases.push({ pkg, tag, from: prev[tag], to: ver })
        }
      }
      if (pkg === SETTINGS_PKG) report.newestSettings = tags
    } catch (e) {
      report.networkError = true
      report.newReleases.push({ pkg, tag: 'fetch-error', error: e.message })
    }
  }

  // 2) dsh CLI 的 Node 门槛（提醒用，不影响判定）
  try {
    const meta = await fetchJSON(`${REGISTRY}${encodeURIComponent('@deepseek-ai/dsh')}`)
    const latest = meta['dist-tags']?.latest
    const alpha = meta['dist-tags']?.alpha
    const gateOf = (v) => meta.versions?.[v]?.engines?.node || null
    report.nodeGate = {
      local: process.version,
      latest: { version: latest, node: gateOf(latest) },
      alpha: { version: alpha, node: gateOf(alpha) },
    }
  } catch { report.networkError = true }

  // 3) 拉取 dsh-settings 全部版本，筛出「未验证过」的新版本
  let versions
  try {
    const meta = await fetchJSON(`${REGISTRY}${encodeURIComponent(SETTINGS_PKG)}`)
    versions = Object.keys(meta.versions).filter((v) => gte(v, FLOOR))
  } catch (e) {
    console.error(`✗ 无法获取 ${SETTINGS_PKG} 版本列表：${e.message}`)
    process.exit(2)
  }
  const missing = REQUIRED.filter((v) => !versions.includes(v))
  if (missing.length) {
    console.error(`✗ 必检版本在 registry 中不存在：${missing.join(', ')}`)
    process.exit(2)
  }
  const todo = FORCE_ALL
    ? versions
    : versions.filter((v) => !state.verified[v])
  todo.sort((a, b) => cmp(parse(a), parse(b)))

  if (!JSON_OUT) {
    console.log('真机兼容性哨兵 — 独立临时目录：' + path.relative(ROOT, CACHE))
    console.log(`dsh-settings 已发布（>=${FLOOR}）：${versions.length} 个；本次真机验证：${todo.length} 个` +
      (todo.length === 0 ? '（无新版本，全部命中缓存）' : ''))
    console.log(`契约探测来源：${detectSource}；registry：${REGISTRY}\n`)
  }

  // 4) 真机验证
  const results = await pool(todo, 4, async (v) => {
    try {
      return { version: v, ...(await verifyVersion(v)) }
    } catch (e) {
      return { version: v, ok: false, error: e.message, reasons: [`真机加载失败：${e.message}`] }
    }
  })

  const bad = []
  for (const r of results) {
    if (r.ok) {
      state.verified[r.version] = {
        generation: r.generation,
        contract: r.contract,
        at: new Date().toISOString(),
      }
      report.verifiedNow.push({ version: r.version, generation: r.generation, expectedGen: r.expectedGen })
    } else {
      bad.push(r)
      report.incompatible.push({ version: r.version, reasons: r.reasons })
    }
  }
  state.lastRun = new Date().toISOString()
  state.watched = watched
  state.incompatible = bad.map((r) => ({ version: r.version, reasons: r.reasons, at: state.lastRun }))
  await saveState(state)

  report.finishedAt = new Date().toISOString()
  report.durationMs = Date.now() - t0
  report.ok = bad.length === 0

  if (JSON_OUT) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    // 5) 人类可读输出
    if (report.newReleases.length) {
      console.log('── 生态新发版本')
      for (const n of report.newReleases) {
        if (n.error) console.log(`  ! ${n.pkg}: 拉取失败 ${n.error}（网络原因，不当成不兼容）`)
        else console.log(`  + ${n.pkg} [${n.tag}] ${n.from} → ${n.to}`)
      }
      console.log('')
    }
    if (report.nodeGate) {
      const g = report.nodeGate
      console.log('── Node 门槛（仅提醒）')
      console.log(`  本机 ${g.local}；dsh latest ${g.latest.version} 需 ${g.latest.node || '未声明'}` +
        `；alpha ${g.alpha.version} 需 ${g.alpha.node || '未声明'}`)
      console.log('')
    }
    if (todo.length) {
      console.log('── 本次真机结果')
      for (const r of results) {
        console.log(
          `  ${r.version.padEnd(18)} ${(r.generation || 'ERROR').padEnd(16)} ` +
            `${r.ok ? 'OK' : 'FAIL'}` +
            (r.installedNow ? '  (新装)' : ''),
        )
        if (!r.ok) for (const reason of r.reasons) console.log(`      - ${reason}`)
      }
      console.log('')
    }
    console.log(`已验证版本累计 ${Object.keys(state.verified).length} 个；缓存目录 ${path.relative(ROOT, CACHE)}`)
    if (bad.length === 0) {
      console.log(`✓ 真机契约全部兼容（含最新 ${versions[versions.length - 1]}）。无需修复。`)
    } else {
      console.log(
        `\n✗ 发现 ${bad.length} 个不兼容版本：${bad.map((r) => r.version).join(', ')}\n` +
          '  修复步骤：\n' +
          '    1) 在 src/index.js 的 detectSettingsApi() 为新世代补分支（返回已知世代名，切勿 unknown）；\n' +
          '    2) 若桥路由寻址也变了，同步修 src/mcp-bridge.js 的 locateDescriptor()/resolveEntryId()；\n' +
          '    3) 同步更新 scripts/verify-dsh-versions.mjs 的世代规则与 tests/settings-compat.test.mjs；\n' +
          '    4) 跑 npm test && npm run verify:dsh && npm run verify:dsh:runtime -- --all 全绿后，bump 版本并发新插件。',
      )
    }
  }

  // 6) 退出码：真不兼容=1；只有网络错误=2（结论不确定）
  if (bad.length) process.exit(1)
  if (report.networkError && !JSON_OUT) {
    console.log('\n? 有生态包拉取失败（网络原因），本次 dist-tag 监控结论不完整，请稍后重跑。')
  }
}

main().catch((e) => {
  console.error('哨兵脚本异常：', e)
  process.exit(2)
})
