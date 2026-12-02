/**
 * Edge-case and failure-path tests for dsh-workspace-identity.
 *
 * These go beyond the happy path: multiple workspaces sharing a path, malformed
 * registries, unwritable files, corrupted markers, unicode paths, idempotency.
 *
 *   node test/edge.mjs
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const normalize = (v) => String(v ?? '').replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase()

const root = join(tmpdir(), `dsh-wi-edge-${process.pid}`)
const home = join(root, 'home')
process.env.DSH_HOME = home

const { heal, sweep, findRenamed, ensureMarker, repointRegistry, pruneRecords, sweepRegistry, auditLinks, classifySessions } = await import('../index.js')

const results = []
const check = (label, ok, detail = '') => results.push({ label, ok, detail: ok ? '' : String(detail) })

const registryPath = join(home, 'storages', 'workspace.json')
const recordsPath = join(home, 'workspace-identity', 'records.json')

function reset() {
  rmSync(root, { recursive: true, force: true })
  mkdirSync(join(home, 'storages'), { recursive: true })
}

function writeRegistry(workspaces) {
  writeFileSync(
    registryPath,
    JSON.stringify(
      { unit: { name: 'workspace', version: 2 }, global: { initialized: true }, tables: { workspaces } },
      null,
      2,
    ),
  )
}

function record(path, sessionIds = [], title = 'ws') {
  return { path, title, sessionIds, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
}

const readState = () => JSON.parse(readFileSync(registryPath, 'utf8'))

// ---------- 1. 多工作区：只改拥有该会话的那条 ----------
reset()
const wsA = join(root, 'wsA')
const wsB = join(root, 'wsB')
mkdirSync(wsA, { recursive: true })
mkdirSync(wsB, { recursive: true })
// 两条记录指向同一个旧路径；只有 A 拥有本会话
writeRegistry({ A: record(wsA, ['session-1'], 'A'), B: record(wsA, ['session-2'], 'B') })
repointRegistry(wsA, wsB, 'session-1')
let state = readState()
check('只改拥有该会话的工作区', state.tables.workspaces.A.path === wsB && state.tables.workspaces.A.path !== state.tables.workspaces.B.path, JSON.stringify({ a: state.tables.workspaces.A.path, b: state.tables.workspaces.B.path }))
check('保留其他字段（title/sessionIds/createdAt）', state.tables.workspaces.A.title === 'A' && state.tables.workspaces.A.sessionIds[0] === 'session-1' && state.tables.workspaces.A.createdAt === '2026-01-01T00:00:00.000Z')

// ---------- 2. 无匹配记录 ----------
reset()
mkdirSync(wsA, { recursive: true })
writeRegistry({ A: record(join(root, 'somewhere-else'), ['session-1'], 'A') })
const before = readFileSync(registryPath, 'utf8')
check('无匹配记录时返回 false', repointRegistry(wsA, wsB, 'session-1') === false)
check('无匹配记录时文件不变', readFileSync(registryPath, 'utf8') === before)

// ---------- 3. 幂等：已是新路径 ----------
reset()
mkdirSync(wsB, { recursive: true })
writeRegistry({ A: record(wsB, ['session-1'], 'A') })
check('已指向新路径时返回 false', repointRegistry(wsA, wsB, 'session-1') === false)

// ---------- 4. 反斜杠 / 正斜杠 / 大小写混用 ----------
reset()
mkdirSync(wsA, { recursive: true })
writeRegistry({ A: record(wsA.replace(/\\/g, '/').toUpperCase(), ['session-1'], 'A') })
const mixed = repointRegistry(wsA, wsB, 'session-1')
check('路径分隔符与大小写不敏感', mixed === true)

// ---------- 5. 中文路径 ----------
reset()
const cnOld = join(root, '中文目录')
const cnNew = join(root, '中文目录-新')
mkdirSync(cnOld, { recursive: true })
writeRegistry({ A: record(cnOld, ['session-1'], 'A') })
check('中文路径可重定向', repointRegistry(cnOld, cnNew, 'session-1') === true)
check('中文路径写入正确', readState().tables.workspaces.A.path === cnNew)

// ---------- 6. 注册表损坏 / 结构不符 ----------
reset()
writeFileSync(registryPath, '{ not json')
check('损坏 JSON 不抛异常', (() => { try { return repointRegistry(wsA, wsB, 's') === false } catch { return false } })())
writeRegistry({ A: record(wsA, [], 'A') })
const goodFile = readFileSync(registryPath, 'utf8')
writeFileSync(registryPath, JSON.stringify({ unit: {} }))
check('缺少 tables 时拒绝写入', repointRegistry(wsA, wsB, 's') === false)
writeFileSync(registryPath, goodFile)

// ---------- 7. 备份文件 ----------
reset()
mkdirSync(wsA, { recursive: true })
writeRegistry({ A: record(wsA, ['session-1'], 'A') })
repointRegistry(wsA, wsB, 'session-1')
check('写入后生成 .bak', existsSync(`${registryPath}.bak`))
check('.bak 是合法 JSON', (() => { try { JSON.parse(readFileSync(`${registryPath}.bak`, 'utf8')); return true } catch { return false } })())
check('没有残留 .tmp 文件', readdirSync(join(home, 'storages')).every((f) => !f.endsWith('.tmp')))

// ---------- 8. 只读目录：写入失败要干净退出 ----------
reset()
mkdirSync(wsA, { recursive: true })
writeRegistry({ A: record(wsA, ['session-1'], 'A') })
const storagesDir = join(home, 'storages')
let readOnlyResult = true
if (process.platform !== 'win32') {
  // chmod on Windows does not block directory writes, so this case is POSIX-only.
  chmodSync(storagesDir, 0o555)
  readOnlyResult = repointRegistry(wsA, wsB, 'session-1')
  chmodSync(storagesDir, 0o755)
  check('只读目录下返回 false 而不抛', readOnlyResult === false)
  check('只读目录下无残留 .tmp', readdirSync(storagesDir).every((f) => !f.endsWith('.tmp')))
} else {
  check('只读目录用例（Windows 跳过）', true, '')
  check('只读目录残留检查（Windows 跳过）', readdirSync(storagesDir).every((f) => !f.endsWith('.tmp')))
}

// ---------- 9. 损坏的身份标记不被误认 ----------
reset()
const badMarker = join(root, 'bad-marker')
mkdirSync(badMarker, { recursive: true })
writeFileSync(join(badMarker, '.dsh-workspace-id'), '')
check('空标记文件不被误认', findRenamed(root, 'some-uuid') === null)
check('ensureMarker 修复空标记', /^[0-9a-f-]{36}$/.test(ensureMarker(badMarker)))

// ---------- 10. heal 的失败路径 ----------
reset()
const ctxThrowing = { workingDirectory: { get: () => { throw new Error('no session') }, set: () => {} } }
check('get 抛错时 heal 返回 null', (await heal(ctxThrowing, { session: { id: 's' } })) === null)
check('无 session 时 heal 返回 null', (await heal({ workingDirectory: { get: () => wsA } }, {})) === null)
const ctxNoAgents = { workingDirectory: { get: () => wsA }, agents: { list: () => { throw new Error('boom') } } }
check('agents.list 抛错时 sweep 返回空数组', (await sweep(ctxNoAgents)).length === 0)

// ---------- 11. repointRegistry 关闭时不写注册表 ----------
reset()
mkdirSync(join(root, 'wsX'), { recursive: true })
writeRegistry({ A: record(join(root, 'wsX'), ['session-1'], 'A') })
const wsX = join(root, 'wsX')
let current = wsX
const setCalls = []
const ctx = {
  workingDirectory: { get: () => current, set: (_a, p) => { setCalls.push(p); current = p } },
  agents: { list: () => [] },
}
const id = ensureMarker(wsX)
mkdirSync(join(home, 'workspace-identity'), { recursive: true })
writeFileSync(recordsPath, JSON.stringify({ [wsX]: id }, null, 2))
renameSync(wsX, `${wsX}_renamed`)
const quietHeal = await heal(ctx, { session: { id: 'session-1' } }, { repoint: false })
check('repoint:false 时仍然修复 cwd', quietHeal?.to === `${wsX}_renamed`)
check('repoint:false 时不改注册表', readState().tables.workspaces.A.path === wsX)

// ---------- 12. 记录上限 ----------
reset()
mkdirSync(join(home, 'workspace-identity'), { recursive: true })
const many = {}
mkdirSync(join(root, 'lim'), { recursive: true })
for (let i = 0; i < 620; i++) many[join(root, 'lim', `p${i}`)] = 'x'
many[join(root, 'lim')] = 'keep'
writeFileSync(recordsPath, JSON.stringify(many))
pruneRecords()
const after = JSON.parse(readFileSync(recordsPath, 'utf8'))
check('清理后只保留存在的目录', Object.keys(after).every((p) => existsSync(p)), Object.keys(after).length)
check('存在的目录被保留', Object.keys(after).includes(join(root, 'lim')))

// ---------- 13. sweep 性能（全为有效目录时不做写操作） ----------
reset()
mkdirSync(join(root, 'perf'), { recursive: true })
writeRegistry({ A: record(join(root, 'perf'), ['s0'], 'perf') })
const registryBefore = readFileSync(registryPath, 'utf8')
let fakeCwd = join(root, 'perf')
const perfCtx = {
  workingDirectory: { get: () => fakeCwd, set: () => {} },
  agents: { list: () => Array.from({ length: 50 }, (_, i) => ({ session: { id: `s${i}` } })) },
}
const t0 = Date.now()
const perfOut = await sweep(perfCtx)
const elapsed = Date.now() - t0
check('50 个会话的 sweep < 500ms', elapsed < 500, `${elapsed}ms`)
check('无失效目录时不做修复', perfOut.length === 0)

// ---------- 14. 注册表级自愈（无活动会话也能修） ----------
reset()
const regOld = join(root, 'reg-old')
const regNew = join(root, 'reg-new')
mkdirSync(regNew, { recursive: true })
// 新目录带标记；旧路径已不存在；记录里登记了旧路径的 UUID
const regUuid = ensureMarker(regNew)
mkdirSync(join(home, 'workspace-identity'), { recursive: true })
writeFileSync(recordsPath, JSON.stringify({ [regOld]: regUuid }, null, 2))
writeRegistry({ W: record(regOld, ['session-x'], 'W') })

const regRepaired = await sweepRegistry(null, { depth: 2 })
check('无活动会话也能修复注册表', regRepaired.length === 1, JSON.stringify(regRepaired))
check('注册表指向新目录', readState().tables.workspaces.W.path === regNew, readState().tables.workspaces.W.path)
check('返回了修复详情', regRepaired[0]?.from === regOld && regRepaired[0]?.to === regNew)
check('生成了备份', existsSync(`${registryPath}.bak`))

// 没有 UUID 记录时不动（无法安全识别）
reset()
mkdirSync(join(root, 'unknown-new'), { recursive: true })
ensureMarker(join(root, 'unknown-new'))
writeRegistry({ W: record(join(root, 'unknown-old'), [], 'W') })
const skip = await sweepRegistry(null, { depth: 2 })
check('无身份记录时不猜测', skip.length === 0)

// 路径存在时补标记（mark=true）
reset()
const healthy = join(root, 'healthy')
mkdirSync(healthy, { recursive: true })
writeRegistry({ W: record(healthy, [], 'W') })
await sweepRegistry(null, { depth: 2, mark: true })
check('为正常工作的区补写身份标记', existsSync(join(healthy, '.dsh-workspace-id')))

// mark=false 时不写标记
reset()
const healthy2 = join(root, 'healthy2')
mkdirSync(healthy2, { recursive: true })
writeRegistry({ W: record(healthy2, [], 'W') })
await sweepRegistry(null, { depth: 2, mark: false })
check('mark:false 时不写标记', !existsSync(join(healthy2, '.dsh-workspace-id')))

// ---------- 15. 在线重定向（走 entity.mutate，无需重启） ----------
reset()
const liveOld = join(root, 'live-old')
const liveNew = join(root, 'live-new')
mkdirSync(liveNew, { recursive: true })
const liveUuid = ensureMarker(liveNew)
mkdirSync(join(home, 'workspace-identity'), { recursive: true })
writeFileSync(recordsPath, JSON.stringify({ [liveOld]: liveUuid }, null, 2))
writeRegistry({ WS: record(liveOld, ['s1'], 'WS') })

const mutateCalls = []
const liveCtx = {
  workspaceRegistry: {
    list: () => [{ id: 'WS', path: liveOld, title: 'WS' }],
    get: (id) => (id === 'WS'
      ? {
          id: 'WS',
          path: liveOld,
          mutate: async (fn) => {
            mutateCalls.push(fn({ path: liveOld, title: 'WS' }))
          },
        }
      : undefined),
  },
}

const liveRepaired = await sweepRegistry(liveCtx, { depth: 2 })
check('在线重定向被调用', mutateCalls.length === 1, JSON.stringify(mutateCalls))
check('传给 mutate 的是新路径', mutateCalls[0]?.path === liveNew, String(mutateCalls[0]?.path))
check('结果标记为 live', liveRepaired[0]?.live === true, JSON.stringify(liveRepaired))
check('在线成功时不改文件（避免与宿主冲突）', readState().tables.workspaces.WS.path === liveOld)

// mutate 缺失时回退到写文件
reset()
const fallbackOld = join(root, 'fb-old')
const fallbackNew = join(root, 'fb-new')
mkdirSync(fallbackNew, { recursive: true })
const fbUuid = ensureMarker(fallbackNew)
mkdirSync(join(home, 'workspace-identity'), { recursive: true })
writeFileSync(recordsPath, JSON.stringify({ [fallbackOld]: fbUuid }, null, 2))
writeRegistry({ WS: record(fallbackOld, ['s1'], 'WS') })
const weakCtx = { workspaceRegistry: { list: () => [{ id: 'WS', path: fallbackOld }], get: () => ({ id: 'WS', path: fallbackOld }) } }
const fbRepaired = await sweepRegistry(weakCtx, { depth: 2 })
check('缺少 mutate 时回退写文件', fbRepaired[0]?.live === false && readState().tables.workspaces.WS.path === fallbackNew, JSON.stringify(fbRepaired))

// ---------- 16. 链接体检（发现装在工作区内的 link 插件） ----------
reset()
const wsInside = join(root, 'ws-inside')
mkdirSync(wsInside, { recursive: true })
writeRegistry({ W: record(wsInside, [], 'W') })
mkdirSync(join(home, 'profiles', 'p1'), { recursive: true })
writeFileSync(
  join(home, 'profiles', 'p1', 'package.json'),
  JSON.stringify({
    name: 'p1',
    dependencies: {
      'plugin-inside': `link:${wsInside.replace(/\\/g, '/')}`,
      'plugin-outside': 'link:D:/dsh-plugins/whatever',
      'plugin-npm': '^1.0.0',
    },
  }),
)

const findings = auditLinks(null)
check('发现装在工作区内的 link 插件', findings.length === 1, JSON.stringify(findings))
check('报告了插件名与工作区', findings[0]?.plugin === 'plugin-inside' && findings[0]?.workspace === wsInside)
check('不误报工作区外的 link', !findings.some((f) => f.plugin === 'plugin-outside'))
check('不误报 npm 依赖', !findings.some((f) => f.plugin === 'plugin-npm'))

// 工作区外的情况应零告警
reset()
mkdirSync(join(home, 'profiles', 'p1'), { recursive: true })
writeRegistry({ W: record(join(root, 'not-a-workspace'), [], 'W') })
writeFileSync(
  join(home, 'profiles', 'p1', 'package.json'),
  JSON.stringify({ name: 'p1', dependencies: { ok: 'link:D:/dsh-plugins/x' } }),
)
check('全部装在工作区外时零告警', auditLinks(null).length === 0)

// 影子副本：工作区里放着同名插件，但链接指向别处
reset()
const shadowWs = join(root, 'shadow-ws')
mkdirSync(shadowWs, { recursive: true })
writeFileSync(join(shadowWs, 'package.json'), JSON.stringify({ name: 'plugin-x', version: '1.0.0' }))
writeRegistry({ W: record(shadowWs, [], 'W') })
mkdirSync(join(home, 'profiles', 'p1'), { recursive: true })
writeFileSync(
  join(home, 'profiles', 'p1', 'package.json'),
  JSON.stringify({ name: 'p1', dependencies: { 'plugin-x': 'link:D:/dsh-plugins/plugin-x' } }),
)
const shadowFindings = auditLinks(null)
check('发现工作区里的影子副本', shadowFindings.some((f) => f.shadow === true && f.plugin === 'plugin-x'), JSON.stringify(shadowFindings))
check('影子副本标注了真实链接目标', shadowFindings.find((f) => f.shadow)?.target === 'D:/dsh-plugins/plugin-x')

// 链接就指向工作区本身时，不算影子
reset()
const selfWs = join(root, 'self-ws')
mkdirSync(selfWs, { recursive: true })
writeFileSync(join(selfWs, 'package.json'), JSON.stringify({ name: 'plugin-y', version: '1.0.0' }))
writeRegistry({ W: record(selfWs, [], 'W') })
mkdirSync(join(home, 'profiles', 'p1'), { recursive: true })
writeFileSync(
  join(home, 'profiles', 'p1', 'package.json'),
  JSON.stringify({ name: 'p1', dependencies: { 'plugin-y': `link:${selfWs.replace(/\\/g, '/')}` } }),
)
const selfFindings = auditLinks(null)
check('链接指向工作区本身时不算影子', !selfFindings.some((f) => f.shadow === true), JSON.stringify(selfFindings))
check('但会报告装在工作区内', selfFindings.some((f) => f.plugin === 'plugin-y' && !f.shadow))

// ---------- 17. 改名后又挪进别的文件夹 ----------
reset()
const moveOld = join(root, 'a', 'ws')
mkdirSync(moveOld, { recursive: true })
const moveId = ensureMarker(moveOld)
const moveNew = join(root, 'b', 'ws-renamed')
mkdirSync(join(root, 'b'), { recursive: true })
renameSync(moveOld, moveNew)
check('移动到别的父目录后仍能找到', findRenamed(moveOld, moveId, 2) === moveNew, String(findRenamed(moveOld, moveId, 2)))

// 同名但无标记的目录不应被误认
const decoy = join(root, 'b2', 'ws')
mkdirSync(decoy, { recursive: true })
check('无标记的同名目录不误认', findRenamed(moveOld, moveId, 2) === moveNew)

// ---------- 18. 旧路径联接（让运行中的会话继续可用） ----------
reset()
const jOld = join(root, 'j-old')
const jNew = join(root, 'j-new')
mkdirSync(jOld, { recursive: true })
writeFileSync(join(jOld, 'data.txt'), 'payload')
const jId = ensureMarker(jOld)
mkdirSync(join(home, 'workspace-identity'), { recursive: true })
writeFileSync(recordsPath, JSON.stringify({ [jOld]: jId }, null, 2))
writeRegistry({ W: record(jOld, ['s1'], 'W') })
renameSync(jOld, jNew)

const jctx = {
  workingDirectory: { get: () => jOld, set: () => {} },
  agents: { list: () => [] },
}
const jResult = await sweepRegistry(jctx, { depth: 2, junction: true })
if (process.platform === 'win32') {
  check('改名后在旧路径建立了联接', existsSync(jOld), 'exists=' + existsSync(jOld))
  check('通过旧路径仍能读到文件', (() => {
    try { return readFileSync(join(jOld, 'data.txt'), 'utf8') === 'payload' } catch { return false }
  })())
  check('结果标记了 junction', jResult[0]?.junction === true, JSON.stringify(jResult[0]))
} else {
  check('非 Windows 不建联接（跳过）', jResult[0]?.junction === false, String(jResult[0]?.junction))
}

// 默认不建联接：旧路径保持失效（符合"单一路径"的设计）
reset()
const njOld = join(root, 'nj-old')
const njNew = join(root, 'nj-new')
mkdirSync(njOld, { recursive: true })
const njId = ensureMarker(njOld)
mkdirSync(join(home, 'workspace-identity'), { recursive: true })
writeFileSync(recordsPath, JSON.stringify({ [njOld]: njId }, null, 2))
writeRegistry({ W: record(njOld, [], 'W') })
renameSync(njOld, njNew)
await sweepRegistry(null, { depth: 2 })
check('默认不建联接（旧路径保持失效）', !existsSync(njOld))

// ---------- 19. 会话重新归属（改名后侧边栏不再"未分类"） ----------
reset()
const clsPath = join(root, 'cls-ws')
mkdirSync(clsPath, { recursive: true })
let mutatedRecord = null
const clsEntity = {
  id: 'W',
  path: clsPath,
  record: { path: clsPath, sessionIds: [] },
  async mutate(fn) {
    mutatedRecord = fn({ path: clsPath, sessionIds: [] })
  },
}
const clsCtx = {
  get: (name) =>
    ({
      workspaceRegistry: { list: () => [clsEntity] },
      agents: { list: () => [{ session: { id: 'sess-1' } }] },
      workingDirectory: { get: () => clsPath },
    })[name],
}
const attached = await classifySessions(clsCtx)
check('把会话挂回对应工作区', attached.length === 1 && attached[0].sessionId === 'sess-1', JSON.stringify(attached))
check('写入的 sessionIds 含该会话', Array.isArray(mutatedRecord?.sessionIds) && mutatedRecord.sessionIds.includes('sess-1'), JSON.stringify(mutatedRecord))

// 已在列表里时不重复写入
const clsEntity2 = { id: 'W', path: clsPath, record: { path: clsPath, sessionIds: ['sess-1'] }, mutate: async () => { throw new Error('不应写入') } }
const clsCtx2 = {
  get: (name) =>
    ({
      workspaceRegistry: { list: () => [clsEntity2] },
      agents: { list: () => [{ session: { id: 'sess-1' } }] },
      workingDirectory: { get: () => clsPath },
    })[name],
}
check('已归属时不重复写入', (await classifySessions(clsCtx2)).length === 0)

// ---------- 20. heal 只给「已注册工作区」打身份标记 ----------
reset()
const unregistered = join(root, "not-a-workspace")
mkdirSync(unregistered, { recursive: true })

const makeHealCtx = (isRegistered) => ({
  workingDirectory: { get: () => unregistered, set: () => {} },
  agents: { list: () => [] },
  workspaceRegistry: {
    list: () => (isRegistered ? [{ id: "W", path: unregistered, record: { path: unregistered, sessionIds: [] } }] : []),
    get: () => undefined,
  },
})
const fakeAgent = { session: { id: "sess-marker" } }
const readRecordsSafe = () => {
  try {
    return JSON.parse(readFileSync(recordsPath, "utf8"))
  } catch {
    return {}
  }
}

await heal(makeHealCtx(false), fakeAgent, {})
check("未注册目录不写身份标记", !existsSync(join(unregistered, ".dsh-workspace-id")))
check("未注册目录不进记录表", !Object.keys(readRecordsSafe()).some((k) => k === unregistered))

await heal(makeHealCtx(true), fakeAgent, {})
check("已注册目录照常写标记", existsSync(join(unregistered, ".dsh-workspace-id")))
check("已注册目录进入记录表", Object.keys(readRecordsSafe()).some((k) => k === unregistered))

const passed = results.filter((r) => r.ok).length
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.label}${r.detail ? `  (${r.detail})` : ''}`)
console.log(`\n${passed}/${results.length} 通过`)
rmSync(root, { recursive: true, force: true })
process.exitCode = passed === results.length ? 0 : 1
