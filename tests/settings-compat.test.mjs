/**
 * settings 接口兼容层测试。
 *
 * 这些用例钉住的是「DSH 一直在升级」这件事本身：
 * - 0.1.2-alpha.2 ~ 0.1.6 用 `installSection` 注册命名空间；
 * - 0.1.7-alpha.1 起（含 0.2.x）删掉了它，改成「Config 里 volatile 字段 +
 *   按 profile 条目 id 寻址」；
 * - 认不出来的新接口不能崩，只能降级成「界面配置不可用」。
 *
 * 以及两条容易静默失效的细节：`servers` 必须是 volatile（否则 0.1.7+ 的
 * 自动表单根本看不到它），桥路由必须能按条目 id 找到自己的描述符。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Config, detectSettingsApi, resolveEntryId } from '../src/index.js'
import { unwrapVolatile } from '../src/inventory.js'
import { BRIDGE_NAMESPACE, locateDescriptor } from '../src/mcp-bridge.js'

/** 与 src/index.js 的 SETTINGS_NAMESPACE 保持一致的镜像，避免测试反向导出内部常量 */
const SETTINGS_NAMESPACE_FALLBACK = BRIDGE_NAMESPACE

test('detectSettingsApi 认出 installSection 世代（0.1.2-alpha.2 ~ 0.1.6）', () => {
  const settings = {
    installSection() {},
    describe: () => [],
    mutate: async () => {},
  }
  assert.equal(detectSettingsApi(settings), 'install-section')
})

test('detectSettingsApi 两代接口都在时优先走 installSection（旧宿主语义更明确）', () => {
  const settings = {
    installSection() {},
    configure() {},
  }
  assert.equal(detectSettingsApi(settings), 'install-section')
})

test('detectSettingsApi 认出 volatile-config 世代（0.1.7+ / 0.2.x）', () => {
  const settings = {
    configure() {},
    describe: () => [],
    mutate: async () => {},
  }
  assert.equal(detectSettingsApi(settings), 'volatile-config')
})

test('detectSettingsApi 对未来新接口返回 unknown 而不是抛错', () => {
  assert.equal(detectSettingsApi({}), 'unknown')
  assert.equal(detectSettingsApi(undefined), 'unknown')
  assert.equal(detectSettingsApi({ installSection: 1 }), 'unknown')
})

test('resolveEntryId 从运行中 fiber 的 entry 取条目 id', () => {
  const ctx = { fiber: { entry: { options: { id: 'wall-mcp-manager' } } } }
  assert.equal(resolveEntryId(ctx), 'wall-mcp-manager')
})

test('resolveEntryId 取不到（apply 阶段无 entry / 空 id）时退回命名空间', () => {
  assert.equal(resolveEntryId({}), SETTINGS_NAMESPACE_FALLBACK)
  assert.equal(resolveEntryId({ fiber: {} }), SETTINGS_NAMESPACE_FALLBACK)
  assert.equal(resolveEntryId({ fiber: { entry: { options: { id: '' } } } }), SETTINGS_NAMESPACE_FALLBACK)
  assert.equal(resolveEntryId(undefined), SETTINGS_NAMESPACE_FALLBACK)
})


test('Config 的 servers 字段标记为 volatile（0.1.7+ 自动表单只投影 volatile 字段）', () => {
  const servers = Config.dict.servers
  assert.equal(servers.meta?.volatile, true)
})

test('Config 仍能正常解析服务清单，且未填字段落到默认值', () => {
  const parsed = Config({ servers: { fs: { command: 'npx', enabled: true } } })
  // 必须经 unwrapVolatile 读：schemastery 3.18.4+ 会把 volatile 字段包成 { get }
  const servers = unwrapVolatile(parsed.servers)
  assert.equal(servers.fs.command, 'npx')
  assert.equal(servers.fs.enabled, true)
  assert.equal(servers.fs.transport, 'stdio')
  assert.deepEqual(servers.fs.args, [])
})

test('Config 空配置解析出空 servers，不因 volatile 变成 undefined', () => {
  const parsed = Config({})
  assert.deepEqual({ ...unwrapVolatile(parsed.servers) }, {})
})

/** 造一个只实现 describe 的最小 settings 服务 */
const withDescriptors = (list) => ({ describe: () => list })

test('locateDescriptor 命中 installSection 世代：ns 即命名空间', () => {
  const descriptor = { ns: BRIDGE_NAMESPACE, value: { servers: {} } }
  assert.equal(locateDescriptor(withDescriptors([descriptor]), () => BRIDGE_NAMESPACE), descriptor)
})

test('locateDescriptor 命中 0.1.7+ 世代：ns 是 profile 条目 id', () => {
  const mine = { ns: 'wall-mcp-manager', value: { servers: {} } }
  const other = { ns: 'ui-settings', value: {} }
  const list = [other, mine]
  assert.equal(locateDescriptor(withDescriptors(list), () => 'wall-mcp-manager'), mine)
})

test('locateDescriptor 在运行时键失效时按条目 id 后缀兜底', () => {
  const mine = { ns: 'wall-mcp-manager', value: { servers: {} } }
  assert.equal(locateDescriptor(withDescriptors([mine]), () => 'stale-key'), mine)
})

test('locateDescriptor 找不到自己的描述符时返回 undefined（绝不猜别人的写）', () => {
  const others = [{ ns: 'ui-settings', value: {} }, { ns: 'dsh-client-info', value: {} }]
  assert.equal(locateDescriptor(withDescriptors(others), () => 'wall-mcp-manager'), undefined)
  assert.equal(locateDescriptor(withDescriptors([]), undefined), undefined)
})
