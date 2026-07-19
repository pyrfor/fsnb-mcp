import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import type { Manifest } from './types.js'

export function getDataDir(): string {
  return process.env.FSNB_DATA_DIR ?? join(homedir(), '.fsnb-mcp', 'data')
}

export function getDbPath(): string {
  if (process.env.FSNB_DB) return process.env.FSNB_DB
  return join(getDataDir(), 'fsnb.sqlite')
}

export function getManifestPath(): string {
  const dbPath = getDbPath()
  const dir = dbPath.endsWith('.sqlite') ? join(dbPath, '..') : dbPath
  return join(dir, 'manifest.json')
}

export function loadManifest(): Manifest | null {
  const manifestPath = getManifestPath()
  if (!existsSync(manifestPath)) return null
  try {
    return JSON.parse(readFileSync(manifestPath, 'utf-8')) as Manifest
  } catch {
    return null
  }
}

export function dbMissingResponse(): string {
  return JSON.stringify(
    {
      error: 'База ФСНБ не найдена',
      dbPath: getDbPath(),
      manifestPath: getManifestPath(),
      fix: 'Запустите scripts/ingest/fgiscs-xml.mjs или scripts/build-sample.mjs, либо задайте FSNB_DB',
    },
    null,
    2,
  )
}
