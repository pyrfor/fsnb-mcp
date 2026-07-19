import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { getDbPath } from '../config.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

let dbInstance: DatabaseSync | null = null

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance

  const dbPath = getDbPath()
  dbInstance = new DatabaseSync(dbPath, { readOnly: true })
  dbInstance.exec('PRAGMA foreign_keys = ON')
  return dbInstance
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close()
    dbInstance = null
  }
}

/** Test helper — override the singleton with a specific path. */
export function setDbPathForTests(dbPath: string): DatabaseSync {
  closeDb()
  dbInstance = new DatabaseSync(dbPath, { readOnly: true })
  dbInstance.exec('PRAGMA foreign_keys = ON')
  return dbInstance
}

export function resetDb(): void {
  closeDb()
}

export function openWritableDb(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath)
  const schema = readFileSync(join(__dirname, 'schema.sql'), 'utf-8')
  db.exec(schema)
  return db
}

export function assertSchema(db: DatabaseSync): void {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='rates'").get()
  if (!row) {
    throw new Error('Invalid FSNB database: missing rates table')
  }
}
