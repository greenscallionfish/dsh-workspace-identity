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

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

export const name = 'workspace-identity'
export const inject = ['workingDirectory', 'agents']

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

/** Drop records whose directory no longer exists, so the file cannot grow stale. */
export function pruneRecords(records = readRecords()) {
  const kept = {}
  let removed = 0
  for (const [path, id] of Object.entries(records)) {
    if (existsSync(path)) kept[path] = id
    else removed++
  }
  if (removed) writeRecords(kept)
  return { records: kept, removed }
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
      try {
        if (readFileSync(join(candidate, MARKER), 'utf8').trim() === id) return candidate
      } catch {
        /* not a marked workspace */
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
export async function heal(ctx, agent, { depth = 2, repoint = true } = {}) {
  const session = agent?.session
  if (!session) return null

  let cwd
  try {
    cwd = ctx.workingDirectory.get(session)
  } catch {
    return null
  }
  if (!cwd) return null

  if (existsSync(cwd)) {
    try {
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

  await ctx.workingDirectory.set(agent, found)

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

  return { from: cwd, to: found, registry }
}

/**
 * Repair the workspace registry itself — no live session required.
 *
 * This is the case that polling live agents cannot cover: the folder is renamed while
 * nothing is open, so no agent ever observes the missing path. Here we walk every
 * registered workspace, give it an identity marker, and repoint the ones whose path
 * vanished to the sibling that carries the same UUID.
 *
 * @returns {Array<{id: string, title: string, from: string, to: string}>}
 */
export function sweepRegistry({ depth = 2, mark = true } = {}) {
  const file = registryFile()
  let state
  try {
    state = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return []
  }

  const workspaces = state?.tables?.workspaces
  if (!workspaces || typeof workspaces !== 'object') return []

  const records = readRecords()
  const repaired = []
  let recordsChanged = false

  for (const [id, record] of Object.entries(workspaces)) {
    if (!record || typeof record.path !== 'string') continue
    const path = record.path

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

    const uuid = records[path]
    if (!uuid) continue // cannot identify safely without an identity

    const found = findRenamed(path, uuid, depth)
    if (!found) continue

    record.path = found
    record.updatedAt = new Date().toISOString()
    records[found] = uuid
    recordsChanged = true
    repaired.push({ id, title: record.title ?? '', from: path, to: found })
  }

  if (recordsChanged) writeRecords(records)

  if (repaired.length) {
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
export async function sweep(ctx, { depth = 2, repoint = true } = {}) {
  let agents = []
  try {
    agents = ctx.agents?.list?.() ?? []
  } catch {
    return []
  }

  const repaired = []
  for (const agent of agents) {
    try {
      const result = await heal(ctx, agent, { depth, repoint })
      if (result) repaired.push({ session: agent.session?.id, ...result })
    } catch {
      /* one bad agent must not stop the sweep */
    }
  }
  return repaired
}

export function apply(ctx, config = {}) {
  const depth = Number(config.searchDepth ?? 2)
  const repoint = config.repointRegistry !== false
  const intervalMs = Math.max(500, Number(config.pollIntervalMs ?? 2000))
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

  ctx.effect(() => {
    // Stale records (folders that no longer exist) are dropped at startup.
    try {
      const { removed } = pruneRecords()
      if (removed) ctx.logger?.info?.(`workspace-identity: 清理了 ${removed} 条失效路径记录`)
    } catch {
      /* ignore */
    }

    // Repair the registry before anything else needs it (covers renames made while
    // nothing was open — the case live-agent polling cannot see).
    try {
      for (const item of sweepRegistry({ depth, mark: config.markAllWorkspaces !== false })) {
        ctx.logger?.info?.(`workspace-identity: 工作区已改名 ${item.from} → ${item.to}（已更新注册表）`)
      }
    } catch {
      /* registry repair is best effort */
    }

    let running = false
    const tick = async () => {
      if (running) return
      running = true
      try {
        // Packaging hazard: a link-installed plugin breaks when its own folder is renamed.
        try {
          for (const agent of ctx.agents?.list?.() ?? []) {
            const cwd = ctx.workingDirectory.get(agent.session)
            if (cwd && normalize(SELF_DIR).startsWith(`${normalize(cwd)}/`)) {
              warnOnce(
                `插件自身位于工作区内（${SELF_DIR}）——工作区改名会让插件包不可用，建议把插件仓库移到固定目录或改用 github: 安装`,
              )
            }
          }
        } catch {
          /* best effort */
        }

        const repaired = await sweep(ctx, { depth, repoint })
        for (const item of repaired) {
          ctx.logger?.info?.(
            `workspace-identity: 工作区已改名 ${item.from} → ${item.to}` +
              (item.registry ? '（已同步工作区注册表，重启后沙箱跟随）' : '（注册表未更新，仅会话可用）'),
          )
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
  }, 'workspace-identity.poll()')

  // Earliest possible moment for a session: heal before its first turn reaches the
  // directory guard. `agent/created` fires before any step of the new agent.
  ctx.on('agent/created', async (payload) => {
    const agent = payload?.agent ?? payload
    try {
      const result = await heal(ctx, agent, { depth, repoint })
      if (result) {
        ctx.logger?.info?.(`workspace-identity: 工作区已改名 ${result.from} → ${result.to}（会话创建时修复）`)
      }
    } catch {
      /* never throw into the host loop */
    }
  })
}
