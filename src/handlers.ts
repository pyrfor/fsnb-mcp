import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dbMissingResponse, getDbPath, loadManifest } from './config.js'
import {
  getComposition,
  getManifestFromDb,
  getRateByCode,
  normalizeWorkCode,
  searchRates,
  validateCode,
} from './store/query.js'
import { LEGAL_BASIS, SOURCE_PORTAL_URL, type MetaResult, type RateGetResult } from './types.js'
import { getDb, resetDb } from './store/db.js'

function requireDb(): boolean {
  return existsSync(getDbPath())
}

export async function handleRateGet(args: Record<string, unknown>): Promise<string> {
  if (!requireDb()) return dbMissingResponse()

  const workCode = String(args.work_code ?? '')
  if (!workCode) return JSON.stringify({ error: 'Missing required field: work_code' })

  const rate = getRateByCode(workCode)
  if (!rate) {
    return JSON.stringify({ error: `Норма не найдена: ${normalizeWorkCode(workCode)}` })
  }

  const result: RateGetResult = {
    work_code: rate.code,
    name: rate.name,
    unit: rate.unit,
    unit_name: rate.unit_name,
    edition: rate.provenance.source_edition,
  }
  return JSON.stringify(result, null, 2)
}

export async function handleSearch(args: Record<string, unknown>): Promise<string> {
  if (!requireDb()) return dbMissingResponse()

  const query = String(args.query ?? '')
  if (!query) return JSON.stringify({ error: 'Missing required field: query' })

  const fuzzy = Boolean(args.fuzzy)
  const limit = args.limit !== undefined ? Number(args.limit) : 20
  const results = searchRates(query, fuzzy, limit)
  return JSON.stringify(results, null, 2)
}

export async function handleRateComposition(args: Record<string, unknown>): Promise<string> {
  if (!requireDb()) return dbMissingResponse()

  const workCode = String(args.work_code ?? '')
  if (!workCode) return JSON.stringify({ error: 'Missing required field: work_code' })

  const composition = getComposition(workCode)
  if (!composition) {
    return JSON.stringify({ error: `Норма не найдена: ${normalizeWorkCode(workCode)}` })
  }

  return JSON.stringify({ work_code: normalizeWorkCode(workCode), ...composition }, null, 2)
}

export async function handleValidateCode(args: Record<string, unknown>): Promise<string> {
  if (!requireDb()) return dbMissingResponse()

  const workCode = String(args.work_code ?? '')
  if (!workCode) return JSON.stringify({ error: 'Missing required field: work_code' })

  const result = validateCode(workCode)
  return JSON.stringify(result, null, 2)
}

export async function handleMeta(_args: Record<string, unknown>): Promise<string> {
  if (!requireDb()) return dbMissingResponse()

  const manifest = loadManifest() ?? getManifestFromDb()
  if (!manifest) {
    return JSON.stringify({ error: 'manifest.json не найден' })
  }

  const dbSha = createHash('sha256').update(readFileSync(getDbPath())).digest('hex')
  const manifestWithHash = { ...manifest, sha256: dbSha }

  const result: MetaResult = {
    edition: manifest.edition,
    release_date: manifest.release_date,
    source: SOURCE_PORTAL_URL,
    coverage: ['ГЭСН'],
    legal_basis: LEGAL_BASIS,
    manifest: manifestWithHash,
    data_status: manifest.data_status,
  }
  return JSON.stringify(result, null, 2)
}

export function resetHandlersDb(): void {
  resetDb()
}

export const toolHandlers: Record<string, (args: Record<string, unknown>) => Promise<string> | string> = {
  fsnb_rate_get: handleRateGet,
  fsnb_search: handleSearch,
  fsnb_rate_composition: handleRateComposition,
  fsnb_validate_code: handleValidateCode,
  fsnb_meta: handleMeta,
}

export const toolDefinitions = [
  {
    name: 'fsnb_rate_get',
    description: 'Получить норму ГЭСН по коду (gesn:XX-XX-XXX-XX или голый код)',
    inputSchema: {
      type: 'object',
      properties: {
        work_code: { type: 'string', description: 'Код нормы, напр. gesn:01-01-001-01 или 01-01-001-01' },
      },
      required: ['work_code'],
    },
  },
  {
    name: 'fsnb_search',
    description: 'Полнотекстовый поиск норм ГЭСН по наименованию и составу работ (FTS5)',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Поисковый запрос' },
        fuzzy: { type: 'boolean', description: 'LIKE-поиск вместо FTS5 (по умолчанию false)' },
        limit: { type: 'number', description: 'Макс. результатов (по умолчанию 20)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'fsnb_rate_composition',
    description: 'Состав ресурсов нормы: труд, машины, материалы (нормы расхода, не цены)',
    inputSchema: {
      type: 'object',
      properties: {
        work_code: { type: 'string', description: 'Код нормы' },
      },
      required: ['work_code'],
    },
  },
  {
    name: 'fsnb_validate_code',
    description: 'Проверить существование кода нормы в базе',
    inputSchema: {
      type: 'object',
      properties: {
        work_code: { type: 'string', description: 'Код нормы для валидации' },
      },
      required: ['work_code'],
    },
  },
  {
    name: 'fsnb_meta',
    description: 'Метаданные базы: редакция, источник, правовая основа, manifest, data_status',
    inputSchema: { type: 'object', properties: {} },
  },
] as const
