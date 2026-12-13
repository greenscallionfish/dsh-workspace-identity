/**
 * dsh-workspace-identity
 *
 * DSH binds a session to a workspace by path string in several independent places:
 *   - the live session cwd (projection)
 *   - the session log header `cwd`
 *   - `workspace.json` → workspaces[].path (this is what the file sandbox and the
 *     sidebar read)
 *
 * Renaming the folder outside DSH invalidates all of them. This plugin keeps an
 * identity file (`.dsh-workspace-id`) per workspace and, when a path disappears,
 * finds the renamed folder by UUID and repairs what it safely can:
 *
 *   1. the live session cwd  → `workingDirectory.set()`  (verified: turn keeps working)
 *   2. the workspace registry → rewrite that record's path (verified: sandbox follows
 *      after the next DSH start; runtime sandbox keeps the old root until then)
 *
 * It does NOT rewrite session log headers — that is `dsh-workspace-mover`'s job.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'

export const name = 'workspace-identity'
// 不声明必需服务：缺少任何一项时插件仍要加载，并在 probeCapabilities() 里报出降级项。
export const inject = []

const MARKER = '.dsh-workspace-id'
const MAX_RECORDS = 500
const SELF_DIR = fileURLToPath(new URL('.', import.meta.url))

function dshHome() {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh')
}

function recordFile() {
  return join(dshHome(), 'workspace-identity', 'records.json')
}

function registryFile() {
  return join(dshHome(), 'storages', 'workspace.json')
}

function normalize(value) {
  return String(value ?? '').replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase()
}

/**
 * Remember "old path → new path" for every repoint we perform.
 *
 * Needed at startup: a rename drops the sessions out of the workspace record, so the
 * header reconciler cannot find them through `sessionIds`; the scan needs to know which
 * new folder an orphaned session header belongs to.
 */
function renamesPath() {
  return join(dshHome(), 'workspace-identity', 'renames.json')
}

export function readRenames() {
  try {
    const raw = JSON.parse(readFileSync(renamesPath(), 'utf8'))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  } catch {
    return {}
  }
}

export function recordRename(oldPath, newPath) {
  if (!oldPath || !newPath) return
  if (normalize(oldPath) === normalize(newPath)) return
  const all = readRenames()
  all[oldPath] = newPath
  const keys = Object.keys(all)
  if (keys.length > 200) {
    for (const key of keys.slice(0, keys.length - 200)) delete all[key]
  }
  try {
    mkdirSync(dirname(renamesPath()), { recursive: true })
    writeFileSync(renamesPath(), JSON.stringify(all, null, 2), 'utf8')
  } catch {
    /* best effort */
  }
}

/** Read the header line of one stored session log (zstd frame 0 or plain JSONL). */
function readStoredHeader(logPath) {
  let buf
  try {
    buf = readFileSync(logPath)
  } catch {
    return null
  }
  let text
  try {
    const { zstdDecompressSync: inflate } = zlib()
    text =
      buf.length >= 4 && buf.readUInt32LE(0) === 0xfd2fb528 && typeof inflate === 'function'
        ? inflate(buf).toString('utf8')
        : buf.toString('utf8')
  } catch {
    return null
  }
  const line = text.split('\n')[0]
  if (!line) return null
  try {
    const header = JSON.parse(line)
    return header && typeof header === 'object' ? header : null
  } catch {
    return null
  }
}

/** Every stored session on disk, with its header cwd — independent of sessionIds. */
export function scanStoredSessions() {
  const root = join(dshHome(), 'sessions')
  const found = []
  let projects = []
  try {
    projects = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  } catch {
    return found
  }
  for (const project of projects) {
    let dirs = []
    try {
      dirs = readdirSync(join(root, project.name), { withFileTypes: true }).filter((entry) => entry.isDirectory())
    } catch {
      continue
    }
    for (const dir of dirs) {
      const sessionDir = join(root, project.name, dir.name)
      let files = []
      try {
        files = readdirSync(sessionDir).filter((file) => file.startsWith('session.') && (file.endsWith('.jsonl.zstd') || file.endsWith('.jsonl')))
      } catch {
        continue
      }
      for (const file of files) {
        const logPath = join(sessionDir, file)
        const header = readStoredHeader(logPath)
        if (!header?.id) continue
        found.push({ id: header.id, cwd: header.cwd, logPath, header })
      }
    }
  }
  return found
}

/**
 * Read an optional service without letting Cordis throw.
 *
 * Declaring services in `inject` makes them mandatory: if a future DSH renames one,
 * the whole plugin goes inactive and the user sees no reason. Reading through `ctx.get`
 * instead keeps the plugin loaded so it can at least report what is missing.
 */
export function service(ctx, name) {
  try {
    if (typeof ctx?.get === 'function') {
      const value = ctx.get(name);
      if (value !== undefined) return value;
    }
  } catch {
    /* inactive context or unknown service */
  }
  try {
    return ctx?.[name];
  } catch {
    return undefined;
  }
}

/** Which of the interfaces this plugin needs are actually usable right now. */
export function probeCapabilities(ctx) {
  const missing = [];
  const expect = (label, value, methods) => {
    for (const method of methods) {
      if (typeof value?.[method] !== 'function') missing.push(`${label}.${method}`);
    }
  };
  expect('workingDirectory', service(ctx, 'workingDirectory'), ['get', 'set']);
  expect('agents', service(ctx, 'agents'), ['list']);
  expect('workspaceRegistry', service(ctx, 'workspaceRegistry'), ['list']);
  expect('sessionPersistence', service(ctx, 'sessionPersistence'), ['readStoredLog', 'resolveCurrentLog']);
  return { ok: missing.length === 0, missing };
}

/**
 * zstd 只在真正迁移日志时才需要，而且是 Node 22.15+ 才有的 API。
 * 顶层 import 会让"宿主 Node 版本较低"直接变成加载失败，因此改为惰性读取。
 */
let zstdModule = null;
function zlib() {
  if (zstdModule) return zstdModule;
  try {
    zstdModule = createRequire(import.meta.url)('node:zlib');
  } catch {
    zstdModule = {};
  }
  return zstdModule;
}

/** 结构不认识的告警只打一次，避免轮询刷屏。 */
const shapeWarned = new Set();
function warnShape(ctx, message) {
  if (shapeWarned.has(message)) return;
  shapeWarned.add(message);
  try {
    ctx?.logger?.warn?.(`workspace-identity: ${message}`);
  } catch {
    /* 告警本身不能抛 */
  }
}

/* ───────────── 用户可查询的状态入口 ─────────────
 * 降级告警只写进宿主日志时，普通用户在 GUI 里看不到。注册一个只读工具，
 * 让用户/agent 可以直接问「插件现在正常吗」。
 */
async function importDefineTool(specifier) {
  try {
    const mod = await import(specifier);
    if (typeof mod.defineTool === 'function') return mod.defineTool;
  } catch {
    /* fall through */
  }
  return null;
}

async function resolveDefineTool() {
  const direct = await importDefineTool('@deepseek-ai/dsh-tools');
  if (direct) return direct;
  const here = dirname(fileURLToPath(import.meta.url));
  const anchors = [
    process.env.DSH_INSTALL_DIR,
    process.resourcesPath ? join(process.resourcesPath, 'app.asar', 'dsh') : null,
    join(dirname(process.execPath), 'resources', 'app.asar', 'dsh'),
  ].filter(Boolean);
  for (const anchor of anchors) {
    try {
      const require = createRequire(pathToFileURL(join(anchor, 'anchor.cjs')).href);
      const resolved = require.resolve('@deepseek-ai/dsh-tools', { paths: [anchor] });
      const viaAnchor = await importDefineTool(pathToFileURL(resolved).href);
      if (viaAnchor) return viaAnchor;
    } catch {
      /* try next anchor */
    }
  }
  return null;
}

/** 当前插件状态：给用户看的一句话 + 机器可读的降级项。 */
export function buildStatus(ctx) {
  const probe = probeCapabilities(ctx);
  let records = {};
  let renames = {};
  try {
    records = readRecords();
  } catch {
    records = {};
  }
  try {
    renames = readRenames();
  } catch {
    renames = {};
  }
  return {
    plugin: 'dsh-workspace-identity',
    healthy: probe.ok,
    degraded: !probe.ok,
    missing: probe.missing,
    message: probe.ok
      ? '插件工作正常：接口齐全'
      : `插件以降级模式运行，缺失接口：${probe.missing.join('、')}`,
    records: Object.keys(records).length,
    renames: Object.keys(renames).length,
    paths: {
      records: join(dshHome(), 'workspace-identity', 'records.json'),
      renames: renamesPath(),
      report: join(dshHome(), 'workspace-identity', 'reconcile-report.json'),
    },
  };
}

/** 注册只读状态工具；任何一步失败都只记警告。 */
export async function registerStatusTool(ctx, warn, options = {}) {
  const defineTool = options.defineTool ?? (await resolveDefineTool().catch(() => null));
  if (!defineTool) {
    warn?.('状态工具未注册：找不到 defineTool（@deepseek-ai/dsh-tools）');
    return false;
  }
  const tools = service(ctx, 'tools');
  if (typeof tools?.register !== 'function') {
    warn?.('状态工具未注册：tools 服务不可用');
    return false;
  }
  try {
    tools.register(
      defineTool({
        name: 'workspace_identity_status',
        description:
          'Report whether dsh-workspace-identity is healthy after a DSH upgrade: which DSH interfaces it needs and whether any are missing, plus record/rename counts and file paths. Read-only.',
        parameters: {},
        output: { schema: { type: 'object', additionalProperties: true } },
      }),
      async () => buildStatus(ctx),
    );
    return true;
  } catch (error) {
    warn?.(`状态工具注册失败：${String(error?.message ?? error)}`);
    return false;
  }
}

function readRecords() {
  try {
    const parsed = JSON.parse(readFileSync(recordFile(), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeRecords(records) {
  const entries = Object.entries(records).slice(-MAX_RECORDS)
  try {
    mkdirSync(dirname(recordFile()), { recursive: true })
    writeFileSync(recordFile(), `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`, 'utf8')
  } catch {
    /* housekeeping only */
  }
}

/**
 * Drop records whose directory no longer exists — except paths a workspace still
 * points at: those are the only clue to where a renamed folder went.
 */
export function pruneRecords(records = readRecords(), { keep = new Set() } = {}) {
  const kept = {}
  let removed = 0
  for (const [path, id] of Object.entries(records)) {
    if (existsSync(path) || keep.has(normalize(path))) kept[path] = id
    else removed++
  }
  if (removed) writeRecords(kept)
  return { records: kept, removed }
}

/** Every path a workspace currently points at (live registry first, then the file). */
function registeredPaths(ctx) {
  const keep = new Set()
  try {
    const liveRegistry = ctx?.workspaceRegistry ?? (typeof ctx?.get === 'function' ? ctx.get('workspaceRegistry') : undefined)
    for (const entity of liveRegistry?.list?.() ?? []) {
      if (entity?.path) keep.add(normalize(entity.path))
    }
  } catch {
    /* ignore */
  }
  try {
    const state = JSON.parse(readFileSync(registryFile(), 'utf8'))
    for (const record of Object.values(state?.tables?.workspaces ?? {})) {
      if (record?.path) keep.add(normalize(record.path))
    }
  } catch {
    /* ignore */
  }
  return keep
}

/** Read the identity of a directory, creating it on first sight. */
export function ensureMarker(directory) {
  const marker = join(directory, MARKER)
  try {
    const existing = readFileSync(marker, 'utf8').trim()
    if (existing) return existing
  } catch {
    /* not created yet */
  }
  const id = randomUUID()
  writeFileSync(marker, `${id}\n`, 'utf8')
  return id
}

/** Scan the old path's ancestors for a folder carrying the same identity. */
export function findRenamed(oldPath, id, depth = 2) {
  const roots = []
  let cursor = dirname(resolve(oldPath))
  for (let level = 0; level < depth; level++) {
    roots.push(cursor)
    const next = dirname(cursor)
    if (next === cursor) break
    cursor = next
  }

  const match = (candidate) => {
    try {
      return readFileSync(join(candidate, MARKER), 'utf8').trim() === id
    } catch {
      return false
    }
  }

  // 1) A sibling renamed in place — the common case.
  for (const root of roots) {
    let entries
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const candidate = join(root, entry.name)
      if (normalize(candidate) === normalize(oldPath)) continue
      if (match(candidate)) return candidate
    }
  }

  // 2) Moved into a neighbouring folder (e.g. D:\a\ws → D:\b\ws). One level deeper,
  //    capped so a huge directory cannot stall the poller.
  const MAX_CHILDREN = 300
  for (const root of roots) {
    let entries
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    let scanned = 0
    for (const entry of entries) {
      if (!entry.isDirectory() || scanned >= MAX_CHILDREN) continue
      const branch = join(root, entry.name)
      if (normalize(branch) === normalize(oldPath)) continue
      scanned++
      let inner
      try {
        inner = readdirSync(branch, { withFileTypes: true })
      } catch {
        continue
      }
      for (const child of inner) {
        if (!child.isDirectory()) continue
        const candidate = join(branch, child.name)
        if (match(candidate)) return candidate
      }
    }
  }

  return null
}

/**
 * Point the workspace registry record at the new path, so the file sandbox and the
 * sidebar follow after the next DSH start. Returns true when the record changed.
 *
 * Safety first: someone else (the host, or dsh-workspace-mover) owns this file. So we
 * validate the shape, refuse to write if it changed underneath us, keep a `.bak`, and
 * replace the file atomically — a half-written registry would lose every workspace.
 */
export function repointRegistry(oldPath, newPath, sessionId = null) {
  const file = registryFile()

  let before
  let state
  try {
    before = statSync(file)
    state = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return false
  }

  const workspaces = state?.tables?.workspaces
  if (!workspaces || typeof workspaces !== 'object') return false

  let changed = false
  for (const record of Object.values(workspaces)) {
    // Only touch records that clearly belong to this shape of file.
    if (!record || typeof record.path !== 'string' || typeof record.title !== 'string') continue
    if (normalize(record.path) !== normalize(oldPath)) continue
    // When we know the session, only touch the workspace that owns it.
    if (sessionId && Array.isArray(record.sessionIds) && record.sessionIds.length > 0) {
      if (!record.sessionIds.includes(sessionId)) continue
    }
    record.path = newPath
    record.updatedAt = new Date().toISOString()
    changed = true
  }
  if (!changed) return false

  // Someone else wrote between our read and now: back off instead of clobbering.
  try {
    const now = statSync(file)
    if (now.mtimeMs !== before.mtimeMs || now.size !== before.size) return false
  } catch {
    return false
  }

  try {
    copyFileSync(file, `${file}.bak`)
    const temp = `${file}.${process.pid}.tmp`
    writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    renameSync(temp, file)
  } catch {
    return false
  }
  return true
}

/**
 * Repair one agent's working directory.
 * @returns {Promise<{from: string, to: string, registry: boolean} | null>}
 */
export async function heal(ctx, agent, { depth = 2, repoint = true, junction = false } = {}) {
  const session = agent?.session
  if (!session) return null

  let cwd
  try {
    cwd = service(ctx, 'workingDirectory')?.get?.(session)
  } catch {
    return null
  }
  if (!cwd) return null

  if (existsSync(cwd)) {
    // Only workspaces DSH actually registered get an identity marker. Marking every
    // directory a session happens to run in plants orphan markers that keep otherwise
    // empty folders (and their records) alive forever.
    try {
      if (!registeredPaths(ctx).has(normalize(cwd))) return null
      const id = ensureMarker(cwd)
      const records = readRecords()
      if (records[cwd] !== id) {
        records[cwd] = id
        writeRecords(records)
      }
    } catch {
      /* read-only workspace */
    }
    return null
  }

  const id = readRecords()[cwd]
  if (!id) return null

  const found = findRenamed(cwd, id, depth)
  if (!found) return null

  await service(ctx, 'workingDirectory')?.set?.(agent, found)

  const records = readRecords()
  records[found] = id
  writeRecords(records)

  let registry = false
  if (repoint) {
    try {
      registry = repointRegistry(cwd, found, session.id ?? null)
    } catch {
      /* registry writes are best effort */
    }
  }

  // Keep the old path resolvable so the sandbox root (session header cwd) still works
  // for the session that is running right now.
  recordRename(cwd, found)
  const linked = junction ? ensureOldPathJunction(cwd, found) : false

  return { from: cwd, to: found, registry, junction: linked }
}

/**
 * Repoint the LIVE workspace registry through the host's own write channel.
 * Editing workspace.json is not enough: the running host keeps its own copy in memory
 * and would overwrite the file on its next write.
 *
 * `entity.mutate` is the same channel dsh-workspace-mover uses.
 */
export async function repointLive(ctx, workspaceId, newPath) {
  const registry = ctx?.workspaceRegistry ?? (typeof ctx?.get === 'function' ? ctx.get('workspaceRegistry') : undefined)
  if (!registry || typeof registry.get !== 'function') return false
  let entity
  try {
    entity = registry.get(workspaceId)
  } catch {
    return false
  }
  if (!entity || typeof entity.mutate !== 'function') return false
  try {
    await entity.mutate((record) => ({ ...record, path: newPath }))
    return true
  } catch {
    return false
  }
}

/** Find the live workspace id whose registered path equals `path`. */
function findLiveWorkspaceId(ctx, path) {
  const registry = ctx?.workspaceRegistry ?? (typeof ctx?.get === 'function' ? ctx.get('workspaceRegistry') : undefined)
  if (!registry || typeof registry.list !== 'function') return null
  try {
    for (const entity of registry.list()) {
      if (entity && normalize(entity.path) === normalize(path)) return entity.id
    }
  } catch {
    /* registry not readable */
  }
  return null
}

/**
 * Find `link:`-installed plugins whose target sits inside a registered workspace.
 * Those break the moment that workspace is renamed ("包不可用") — the single most
 * common way this plugin's users lose a working install.
 *
 * @returns {Array<{profile: string, plugin: string, target: string, workspace: string}>}
 */
export function auditLinks(ctx = null) {
  const profilesDir = join(dshHome(), 'profiles')

  const raw = []
  try {
    const live = ctx?.workspaceRegistry ?? (typeof ctx?.get === 'function' ? ctx.get('workspaceRegistry') : undefined)
    for (const entity of live?.list?.() ?? []) if (entity?.path) raw.push(entity.path)
  } catch {
    /* ignore */
  }
  try {
    const state = JSON.parse(readFileSync(registryFile(), 'utf8'))
    for (const record of Object.values(state?.tables?.workspaces ?? {})) if (record?.path) raw.push(record.path)
  } catch {
    /* ignore */
  }
  const workspaces = [...new Set(raw)].map((path) => ({ raw: path, norm: normalize(path) }))
  if (!workspaces.length) return []

  let dirs = []
  try {
    dirs = readdirSync(profilesDir, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  } catch {
    return []
  }

  const findings = []
  for (const dir of dirs) {
    let pkg
    try {
      pkg = JSON.parse(readFileSync(join(profilesDir, dir.name, 'package.json'), 'utf8'))
    } catch {
      continue
    }
    for (const [name, spec] of Object.entries(pkg.dependencies ?? {})) {
      if (typeof spec !== 'string' || !spec.startsWith('link:')) continue
      const target = normalize(spec.slice(5))
      const hit = workspaces.find((ws) => target === ws.norm || target.startsWith(`${ws.norm}/`))
      if (hit) findings.push({ profile: dir.name, plugin: name, target: spec.slice(5), workspace: hit.raw })
    }
  }

  // Shadow copies: a workspace that still holds a package with the same name as a
  // link-installed plugin. Editing that copy changes nothing and says nothing.
  const linked = new Map()
  for (const dir of dirs) {
    let pkg
    try {
      pkg = JSON.parse(readFileSync(join(profilesDir, dir.name, 'package.json'), 'utf8'))
    } catch {
      continue
    }
    for (const [name, spec] of Object.entries(pkg.dependencies ?? {})) {
      if (typeof spec === 'string' && spec.startsWith('link:')) linked.set(name, spec.slice(5))
    }
  }

  for (const workspace of workspaces) {
    let shadow
    try {
      shadow = JSON.parse(readFileSync(join(workspace.raw, 'package.json'), 'utf8'))
    } catch {
      continue
    }
    const name = shadow?.name
    if (!name || !linked.has(name)) continue
    const target = linked.get(name)
    if (normalize(target) === workspace.norm) continue // the link points here: not a shadow
    findings.push({ profile: null, plugin: name, target, workspace: workspace.raw, shadow: true })
  }

  return findings
}

/**
 * Keep the OLD path resolvable by planting a directory junction that points at the new
 * location.
 *
 * Why this matters: the file sandbox derives its root from the session's **log header**
 * cwd (`session.header.cwd`), which cannot be rewritten while the session is running.
 * So after a rename the running session still resolves the old path — and every shell
 * or write call fails with ENOENT. A junction makes the old path resolve again, so the
 * running session keeps working without touching its header.
 *
 * Windows-only (junctions); returns true when a link now exists at the old path.
 */
export function ensureOldPathJunction(oldPath, newPath) {
  if (process.platform !== 'win32') return false
  if (normalize(oldPath) === normalize(newPath)) return false
  if (existsSync(oldPath)) return false // something already lives there; never overwrite
  if (!existsSync(newPath)) return false
  try {
    symlinkSync(newPath, oldPath, 'junction')
    return true
  } catch {
    return false
  }
}

/**
 * Rewrite session log headers so they point at the workspace's current path.
 *
 * The sandbox root comes from `session.header.cwd`, so as long as a header still names
 * the old folder, the session's file tools keep resolving a dead path. Rewriting a live
 * session's log is unsafe (the host holds the append handle), so this runs only at
 * startup — before any session is opened — using the persistence service's own
 * materialization path (temp write + fsync + publish), and only when the old path is
 * really gone.
 *
 * @returns {Promise<{repaired: string[], skipped: Array<{id: string, reason: string}>}>}
 */
export async function reconcileSessionHeaders(ctx) {
  // Cordis throws on reading a service that was never injected, and that throw would
  // escape apply() and turn into a fatal host load failure. Probe through ctx.get only.
  const get = (name) => {
    try {
      if (typeof ctx?.get === 'function') return ctx.get(name)
    } catch {
      /* inactive context or unknown service */
    }
    return undefined
  }

  try {
    return await reconcileSessionHeadersInner(ctx, get)
  } catch {
    return { repaired: [], skipped: [{ id: '*', reason: '会话持久化服务不可用' }] }
  }
}

function scanZstdFrames(buffer) {
  const magic = 4247762216
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 5) throw new Error('torn frame header')
    if (buffer.readUInt32LE(offset) !== magic) throw new Error('bad zstd magic')
    offset += 4
    const descriptor = buffer[offset++]
    const fcsFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictFlag = descriptor & 0x03
    if (!singleSegment) offset += 1
    offset += [0, 1, 2, 4][dictFlag]
    offset += [singleSegment ? 1 : 0, 2, 4, 8][fcsFlag]
    for (;;) {
      if (buffer.length - offset < 3) throw new Error('torn block header')
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const last = (blockHeader & 1) !== 0
      const type = (blockHeader >>> 1) & 3
      const size = blockHeader >>> 3
      if (type === 3) throw new Error('corrupt zstd log')
      offset += type === 1 ? 1 : size
      if (offset > buffer.length) throw new Error('torn block payload')
      if (last) break
    }
    if (checksum) offset += 4
    if (offset > buffer.length) throw new Error('torn checksum')
    frames.push([start, offset])
  }
  return frames
}

/** Rewrite frame 0 (the header line) and keep every following frame byte-identical. */
export function rewriteHeaderCwd(buffer, nextCwd) {
  const frames = scanZstdFrames(buffer)
  if (!frames.length) throw new Error('empty session artifact')
  const [s, e] = frames[0]
  const { zstdDecompressSync } = zlib()
  if (typeof zstdDecompressSync !== 'function') throw new Error('当前 Node 不支持 zstd（需要 22.15+）')
  const text = zstdDecompressSync(buffer.subarray(s, e)).toString('utf8')
  if (!text.endsWith('\n') || text.indexOf('\n') !== text.length - 1) throw new Error('frame 0 is not one header line')
  const header = JSON.parse(text)
  header.cwd = nextCwd
  const { zstdCompressSync, constants } = zlib()
  if (typeof zstdCompressSync !== 'function') throw new Error('当前 Node 不支持 zstd（需要 22.15+）')
  const frame = zstdCompressSync(Buffer.from(JSON.stringify(header) + '\n', 'utf8'), {
    params: { [constants.ZSTD_c_checksumFlag]: 1 },
  })
  return Buffer.concat([frame, buffer.subarray(frames[0][1])])
}

/** Directory name the store uses for a workspace path (e.g. --D-dsh-token-gate--). */
export function projectKey(cwd) {
  const absolute = resolve(cwd)
  const drive = absolute.slice(0, 1).toUpperCase()
  const rest = absolute.slice(3)
  const segments = rest
    .split(/[\\/]+/)
    .filter(Boolean)
    .map((segment) => {
      let out = ''
      for (const ch of segment) {
        out += /[A-Za-z0-9._-]/.test(ch) ? ch : '~' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')
      }
      return out
    })
  return '--' + drive + '-' + segments.join('-') + '--'
}

/**
 * Move one stored session log into the directory for nextCwd with a rewritten header.
 * Backup first, verify by re-reading the new file, only then delete the original.
 */
export function migrateSessionLog(logPath, sessionId, nextCwd) {
  let buffer
  try {
    buffer = readFileSync(logPath)
  } catch (error) {
    return { ok: false, reason: '读取失败：' + error.message }
  }
  let rewritten
  try {
    rewritten = rewriteHeaderCwd(buffer, nextCwd)
  } catch (error) {
    return { ok: false, reason: '重写失败：' + error.message }
  }
  try {
    copyFileSync(logPath, logPath + '.before-repair.bak')
  } catch {
    return { ok: false, reason: '备份失败，已跳过' }
  }

  const targetDir = join(dshHome(), 'sessions', projectKey(nextCwd), sessionId)
  const fileName = logPath.slice(Math.max(logPath.lastIndexOf('\\'), logPath.lastIndexOf('/')) + 1)
  const targetPath = join(targetDir, fileName)
  try {
    mkdirSync(targetDir, { recursive: true })
    writeFileSync(targetPath, rewritten)
  } catch (error) {
    return { ok: false, reason: '写入新日志失败：' + error.message }
  }

  const check = readStoredHeader(targetPath)
  if (!check || normalize(check.cwd) !== normalize(nextCwd)) {
    return { ok: false, reason: '回读校验失败，保留旧文件' }
  }
  try {
    rmSync(logPath, { force: true })
  } catch {
    /* leaving the old file is harmless */
  }
  return { ok: true, path: targetPath }
}

export async function reconcileSessionHeadersInner(ctx, get) {
  const persistence = get('sessionPersistence')
  const registry = get('workspaceRegistry')
  const repaired = []
  const skipped = []

  if (!persistence?.readStoredLog) {
    return { repaired, skipped: [{ id: '*', reason: '会话持久化服务不可用' }] }
  }

  // Never touch a session that is open right now: the host holds its append handle and a
  // second writer would split the log. Startup is safe because no agent exists yet.
  const liveIds = new Set()
  try {
    for (const agent of get('agents')?.list?.() ?? []) {
      const id = agent?.session?.id
      if (id) liveIds.add(id)
    }
  } catch {
    /* no agent service */
  }

  const workspaces = []
  try {
    for (const entity of registry?.list?.() ?? []) {
      workspaces.push({ path: entity.path, sessionIds: entity.record?.sessionIds ?? [] })
    }
  } catch {
    /* fall through to the file */
  }
  if (!workspaces.length) {
    try {
      const state = JSON.parse(readFileSync(registryFile(), 'utf8'))
      for (const record of Object.values(state?.tables?.workspaces ?? {})) {
        workspaces.push({ path: record?.path, sessionIds: record?.sessionIds ?? [] })
      }
    } catch {
      /* ignore */
    }
  }

  const attachTo = async (targetPath, sessionId) => {
    try {
      const entity = registry?.list?.().find((entry) => normalize(entry.path) === normalize(targetPath))
      if (entity && !entity.record?.sessionIds?.includes(sessionId)) await entity.attachSession?.(sessionId)
    } catch {
      /* grouping is cosmetic */
    }
  }

  // Pass 1 — sessions the registry still lists but whose header names a dead folder.
  for (const workspace of workspaces) {
    if (!workspace.path || !existsSync(workspace.path)) continue
    for (const sessionId of workspace.sessionIds) {
      if (liveIds.has(sessionId)) continue
      try {
        const logPath = await persistence.resolveCurrentLog(sessionId)
        if (!logPath || !existsSync(logPath)) continue
        const header = readStoredHeader(logPath)
        if (!header || typeof header.cwd !== 'string') continue
        if (normalize(header.cwd) === normalize(workspace.path)) continue
        if (existsSync(header.cwd)) continue

        const result = migrateSessionLog(logPath, sessionId, workspace.path)
        if (!result.ok) {
          skipped.push({ id: sessionId, reason: result.reason })
          continue
        }
        repaired.push(sessionId)
        await attachTo(workspace.path, sessionId)
      } catch (error) {
        skipped.push({ id: sessionId, reason: String(error?.message ?? error) })
      }
    }
  }

  // Pass 2 — sessions that already dropped out of every workspace record: a rename empties
  // sessionIds, so walk the log store and map the dead header cwd through the rename map.
  const renames = readRenames()
  const done = new Set(repaired)
  for (const stored of scanStoredSessions()) {
    if (done.has(stored.id) || liveIds.has(stored.id)) continue
    const headerCwd = stored.header?.cwd
    if (typeof headerCwd !== 'string' || existsSync(headerCwd)) continue
    const target =
      renames[headerCwd] ??
      Object.entries(renames).find(([old]) => normalize(old) === normalize(headerCwd))?.[1]
    if (!target || !existsSync(target)) {
      skipped.push({ id: stored.id, reason: '旧路径已消失且没有改名记录' })
      continue
    }
    const result = migrateSessionLog(stored.logPath, stored.id, target)
    if (!result.ok) {
      skipped.push({ id: stored.id, reason: result.reason })
      continue
    }
    repaired.push(stored.id)
    await attachTo(target, stored.id)
  }

  return { repaired, skipped }
}

/** Persist the last reconciliation attempt so a restart can be diagnosed. */
function reportReconcile(result) {
  try {
    const path = join(dshHome(), 'workspace-identity', 'reconcile-report.json')
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ at: new Date().toISOString(), ...result }, null, 2), 'utf8')
  } catch {
    /* best effort */
  }
}

/**
 * Repair the workspace registry itself — no live session required.
 *
 * Prefers the live registry write (`entity.mutate`) so the sidebar and sandbox follow
 * immediately; falls back to editing workspace.json when no registry service exists
 * (plain-node tests) or the channel is unavailable.
 *
 * @returns {Promise<Array<{id: string, title: string, from: string, to: string, live: boolean}>>}
 */
export async function sweepRegistry(ctx = null, { depth = 2, mark = true, junction = false } = {}) {
  const file = registryFile()
  let state
  try {
    state = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    warnShape(
      ctx,
      `读不出 workspace.json（${String(error?.message ?? error)}）——工作区自愈已暂停，请检查文件权限或格式`,
    )
    return []
  }

  const fileWorkspaces = state?.tables?.workspaces
  if (!fileWorkspaces || typeof fileWorkspaces !== 'object') {
    // 结构不认识 = 可能 DSH 改了存储格式。绝不能静默失效。
    warnShape(
      ctx,
      'workspace.json 里没有 tables.workspaces（DSH 可能改了存储格式）——自动改名修复已停用，其余功能不受影响。可调用 workspace_identity_status 查看详情',
    )
    return []
  }

  // The live registry is the source of truth: it can disagree with the file (the host
  // loaded it at boot and may still hold an old path we already rewrote on disk).
  let source = null
  try {
    const liveRegistry = ctx?.workspaceRegistry ?? (typeof ctx?.get === 'function' ? ctx.get('workspaceRegistry') : undefined)
    const list = liveRegistry?.list?.()
    if (Array.isArray(list) && list.length > 0) {
      source = list.map((entity) => ({ id: entity.id, path: entity.path, title: entity.title }))
    }
  } catch {
    /* fall back to the file */
  }
  if (!source) {
    source = Object.entries(fileWorkspaces).map(([id, record]) => ({
      id,
      path: record?.path,
      title: record?.title,
    }))
  }

  const records = readRecords()
  const repaired = []
  let recordsChanged = false
  let fileChanged = false

  for (const entry of source) {
    const { id, path } = entry
    if (!path || typeof path !== 'string') continue

    if (existsSync(path)) {
      // Mark it now so a future rename is identifiable even with no session open.
      if (mark && !existsSync(join(path, MARKER))) {
        try {
          const uuid = ensureMarker(path)
          if (records[path] !== uuid) {
            records[path] = uuid
            recordsChanged = true
          }
        } catch {
          /* read-only workspace */
        }
      }
      continue
    }

    // Case A: the file already knows the new path for this same workspace id
    // (we rewrote it while the host still held the old one). Adopt it.
    const fileRecord = fileWorkspaces[id]
    if (fileRecord && typeof fileRecord.path === 'string' && existsSync(fileRecord.path)) {
      if (normalize(fileRecord.path) !== normalize(path)) {
        const live = await repointLive(ctx, id, fileRecord.path)
        recordRename(path, fileRecord.path)
        const linked = junction ? ensureOldPathJunction(path, fileRecord.path) : false
        repaired.push({ id, title: entry.title ?? '', from: path, to: fileRecord.path, live, junction: linked })
      }
      continue
    }

    // Case B: identify the renamed folder by its identity marker.
    const uuid = records[path]
    if (!uuid) continue

    const found = findRenamed(path, uuid, depth)
    if (!found) continue

    const liveId = findLiveWorkspaceId(ctx, path) ?? id
    const live = await repointLive(ctx, liveId, found)
    recordRename(path, found)
    const linked = junction ? ensureOldPathJunction(path, found) : false

    records[found] = uuid
    recordsChanged = true
    repaired.push({ id: liveId, title: entry.title ?? '', from: path, to: found, live, junction: linked })

    if (!live) {
      const record = fileWorkspaces[id]
      if (record && typeof record.path === 'string') {
        record.path = found
        record.updatedAt = new Date().toISOString()
        fileChanged = true
      }
    }
  }

  if (recordsChanged) writeRecords(records)

  if (fileChanged) {
    try {
      copyFileSync(file, `${file}.bak`)
      const temp = `${file}.${process.pid}.tmp`
      writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
      renameSync(temp, file)
    } catch {
      return []
    }
  }

  return repaired
}

/** One polling pass over every live agent. */
export async function sweep(ctx, { depth = 2, repoint = true, junction = false } = {}) {
  let agents = []
  try {
    agents = service(ctx, 'agents')?.list?.() ?? []
  } catch {
    return []
  }

  const repaired = []
  for (const agent of agents) {
    try {
      const result = await heal(ctx, agent, { depth, repoint, junction })
      if (result) repaired.push({ session: agent.session?.id, ...result })
    } catch {
      /* one bad agent must not stop the sweep */
    }
  }
  return repaired
}

/**
 * Re-attach live sessions to the workspace whose path equals their current directory.
 *
 * A rename makes the host recompute workspace membership from the session's log header;
 * while that header still names the old folder the session drops out of its workspace and
 * the sidebar shows it as "未分类". Putting the id back into the record's `sessionIds`
 * restores the grouping immediately, without restarting.
 *
 * @returns {Promise<Array<{workspace: string, sessionId: string}>>}
 */
export async function classifySessions(ctx) {
  const get = (name) => {
    try {
      if (typeof ctx?.get === 'function') return ctx.get(name)
    } catch {
      /* inactive context */
    }
    return undefined
  }

  const attached = []
  try {
    const registry = get('workspaceRegistry')
    const agents = get('agents')
    const workingDirectory = get('workingDirectory')
    if (!registry?.list || !agents?.list || !workingDirectory?.get) return attached

    const list = registry.list()
    for (const agent of agents.list() ?? []) {
      const sessionId = agent?.session?.id
      if (!sessionId) continue
      let cwd
      try {
        cwd = workingDirectory.get(agent.session)
      } catch {
        continue
      }
      if (!cwd) continue
      const entity = list.find((entry) => entry?.path && normalize(entry.path) === normalize(cwd))
      if (!entity) continue
      const ids = entity.record?.sessionIds ?? []
      if (ids.includes(sessionId)) continue
      try {
        // attachSession validates the DURABLE session header against the workspace path
        // (and remembers the path); a raw mutate would be filtered out by candidateMatches.
        if (typeof entity.attachSession === 'function') {
          await entity.attachSession(sessionId)
        } else if (typeof entity.mutate === 'function') {
          await entity.mutate((record) => ({ ...record, sessionIds: [...(record?.sessionIds ?? []), sessionId] }))
        } else {
          continue
        }
        attached.push({ workspace: entity.path, sessionId })
      } catch {
        /* header still names the old folder — the startup rewrite will fix it */
      }
    }
  } catch {
    /* diagnostics only */
  }
  return attached
}

export function apply(ctx, config = {}) {
  const depth = Number(config.searchDepth ?? 2)
  const repoint = config.repointRegistry !== false
  // Junction keeps the OLD path alive, which is a dual-path world. Off by default:
  // the accepted design is "old path dies, headers get rewritten at next start".
  const junction = config.createJunction === true
  const repairHeaders = config.repairSessionHeaders !== false
  const intervalMs = Math.max(500, Number(config.pollIntervalMs ?? 2000))
  // Never let a registration/lifecycle race escalate into a host fatal load failure.
  const safe = (fn, label) => {
    try {
      return fn();
    } catch (error) {
      try {
        ctx.logger?.warn?.(`workspace-identity: ${label} 注册失败 ${String(error?.message ?? error)}`);
      } catch {
        /* logging must not throw either */
      }
      return undefined;
    }
  };
  const warned = new Set()
  const warnOnce = (message) => {
    if (warned.has(message)) return
    warned.add(message)
    try {
      ctx.logger?.warn?.(`workspace-identity: ${message}`)
    } catch {
      /* logging must never throw */
    }
  }

  safe(() => ctx.effect(() => {
    // 用户可查询的状态入口：降级时不是「什么都没发生」。
    void registerStatusTool(ctx, warnOnce).catch(() => {})

    // 版本升级后如果某个接口被改名/移除，插件仍然加载，但必须让人看见降级项，
    // 而不是「装好了却什么都不做」。
    try {
      const probe = probeCapabilities(ctx)
      if (!probe.ok) {
        warnOnce(
          `检测到 ${probe.missing.length} 个 DSH 接口不可用（${probe.missing.join('、')}）——` +
            `插件已进入降级模式，其余功能不受影响。可让 agent 调用 workspace_identity_status 工具查看详情`,
        )
      }
    } catch {
      /* 探测本身绝不影响加载 */
    }

    // Stale records are dropped — but never a path some workspace still points at,
    // because that record is how we recognise where the folder went.
    try {
      const { removed } = pruneRecords(readRecords(), { keep: registeredPaths(ctx) })
      if (removed) ctx.logger?.info?.(`workspace-identity: 清理了 ${removed} 条失效路径记录`)
    } catch {
      /* ignore */
    }

    // Repair the registry before anything else needs it (covers renames made while
    // nothing was open — the case live-agent polling cannot see).
    const repairRegistry = async () => {
      try {
        const repaired = await sweepRegistry(ctx, { depth, mark: config.markAllWorkspaces !== false, junction })
        for (const item of repaired) {
          ctx.logger?.info?.(
            `workspace-identity: 工作区已改名 ${item.from} → ${item.to}` +
              (item.live ? '（已在线更新注册表，无需重启）' : '（已写入注册表文件，重启后生效）') +
              (item.junction ? '（旧路径已建联接，运行中会话也可用）' : ''),
          )
        }
        return repaired.length
      } catch {
        return 0
      }
    }

    const checkLinks = () => {
      if (config.auditLinks === false) return
      try {
        for (const finding of auditLinks(ctx)) {
          if (finding.shadow) {
            warnOnce(
              `工作区「${finding.workspace}」里放着一份插件「${finding.plugin}」的副本，` +
                `但插件实际链接的是「${finding.target}」——改副本不会生效，也不会有任何提示。` +
                `建议删掉副本，或把链接指向你真正在维护的那份`,
            )
            continue
          }
          warnOnce(
            `插件「${finding.plugin}」是以 link 方式装在工作区内的（${finding.target}，属于 ${finding.workspace}）——` +
              `一旦该工作区改名就会显示"包不可用"；建议把插件仓库移到工作区之外，或改用 github:/npm 安装`,
          )
        }
      } catch {
        /* diagnostics only */
      }
    }
    void repairRegistry()

    // Rewrite stale session headers while nothing is writing (startup only).
    if (repairHeaders) {
      void reconcileSessionHeaders(ctx).then(({ repaired, skipped }) => {
        reportReconcile({ repaired, skipped })
        if (repaired.length) {
          ctx.logger?.info?.(`workspace-identity: 已修正 ${repaired.length} 个会话头的 cwd（沙箱根随之更新）`)
        }
        for (const item of skipped) {
          if (item.id !== '*' && /失败|不可用/.test(item.reason)) {
            ctx.logger?.warn?.(`workspace-identity: 会话头未修正 ${item.id}：${item.reason}`)
          }
        }
      })
    }
    checkLinks()

    let running = false
    const tick = async () => {
      if (running) return
      running = true
      try {
        // Packaging hazard: a link-installed plugin breaks when its own folder is renamed.
        try {
          for (const agent of service(ctx, 'agents')?.list?.() ?? []) {
            const cwd = service(ctx, 'workingDirectory')?.get?.(agent.session)
            if (cwd && normalize(SELF_DIR).startsWith(`${normalize(cwd)}/`)) {
              warnOnce(
                `插件自身位于工作区内（${SELF_DIR}）——工作区改名会让插件包不可用，建议把插件仓库移到固定目录或改用 github: 安装`,
              )
            }
          }
        } catch {
          /* best effort */
        }

        // A rename can happen with no session open; catch it here as well.
        await repairRegistry()
        checkLinks()

        const repaired = await sweep(ctx, { depth, repoint, junction })
        for (const item of repaired) {
          ctx.logger?.info?.(
            `workspace-identity: 工作区已改名 ${item.from} → ${item.to}` +
              (item.registry ? '（已同步工作区注册表，重启后沙箱跟随）' : '（注册表未更新，仅会话可用）'),
          )
        }

        // Rename can drop a session out of its workspace ("未分类"); put it back.
        for (const item of await classifySessions(ctx)) {
          ctx.logger?.info?.(`workspace-identity: 会话 ${item.sessionId} 已重新归属 ${item.workspace}`)
        }
      } catch {
        /* polling must never throw into the host loop */
      } finally {
        running = false
      }
    }

    const timer = setInterval(tick, intervalMs)
    void tick()
    return () => clearInterval(timer)
  }, 'workspace-identity.poll()'), 'poll')

  // Earliest possible moment for a session: heal before its first turn reaches the
  // directory guard. `agent/created` fires before any step of the new agent.
  safe(() => ctx.on('agent/created', async (payload) => {
    const agent = payload?.agent ?? payload
    try {
      const result = await heal(ctx, agent, { depth, repoint })
      if (result) {
        ctx.logger?.info?.(`workspace-identity: 工作区已改名 ${result.from} → ${result.to}（会话创建时修复）`)
      }
    } catch {
      /* never throw into the host loop */
    }
  }), 'agent/created')
}
