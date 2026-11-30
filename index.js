/**
 * dsh-workspace-identity
 *
 * DSH binds a session to a workspace by its path string. Rename that folder in
 * Explorer and both the session header `cwd` and the workspace registry point at a
 * directory that no longer exists — the next turn fails with
 * `working-directory: directory does not exist`.
 *
 * This plugin gives every workspace a stable identity file (`.dsh-workspace-id`) and
 * remembers `path → id`. Before each turn, if the session's directory is gone, it looks
 * for a sibling folder carrying the same id and re-binds the session to it
 * (`workingDirectory.set`), so the turn proceeds instead of failing.
 *
 * Deliberately narrow: it does not move folders, rewrite session logs, or touch the
 * workspace registry. It only repairs the running session's working directory.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'

export const name = 'workspace-identity'
export const inject = ['workingDirectory']

const MARKER = '.dsh-workspace-id'
const MAX_RECORDS = 500

function dshHome() {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh')
}

function recordFile() {
  return join(dshHome(), 'workspace-identity', 'records.json')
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
    /* housekeeping only: never fail a turn because the record could not be saved */
  }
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
      if (candidate.toLowerCase() === resolve(oldPath).toLowerCase()) continue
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
 * Repair one agent's working directory. Returns the new path when it moved, else null.
 */
export async function heal(ctx, agent, { depth = 2 } = {}) {
  const session = agent?.session
  if (!session) return null

  let cwd
  try {
    cwd = ctx.workingDirectory.get(session)
  } catch {
    return null
  }
  if (!cwd) return null

  // Directory is fine: make sure it carries an identity for the future.
  if (existsSync(cwd)) {
    try {
      const id = ensureMarker(cwd)
      const records = readRecords()
      if (records[cwd] !== id) {
        records[cwd] = id
        writeRecords(records)
      }
    } catch {
      /* read-only workspace: nothing to remember */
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
  return found
}

export function apply(ctx, config = {}) {
  const depth = Number(config.searchDepth ?? 2)

  const attempt = async (agent) => {
    try {
      const healed = await heal(ctx, agent, { depth })
      if (healed) ctx.logger?.info?.(`workspace-identity: 工作区已改名，会话切换到 ${healed}`)
    } catch (error) {
      ctx.logger?.warn?.(`workspace-identity: 自愈失败 ${String(error?.message ?? error)}`)
    }
  }

  // Run before the turn's directory check so a renamed folder never reaches the guard.
  ctx.on('agent/pre-step', async (payload, next) => {
    if (payload?.agent) await attempt(payload.agent)
    return next()
  }, true)
}
