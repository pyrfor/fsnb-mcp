import type { Composition, CompositionItem, Manifest, Rate, SearchResult, ValidateCodeResult } from '../types.js'
import { UNIT_NAMES } from '../types.js'
import { getDb } from './db.js'

/** Prefer main construction collection when bare code collides across BaseType. */
const BASE_TYPE_PRIORITY = ['ГЭСН', 'ГЭСНр', 'ГЭСНм', 'ГЭСНп', 'ГЭСНмр']

/**
 * Optional collection-specific prefixes. Bare `gesn:` is a consumer namespace
 * (СтройФакт), not BaseType=ГЭСН — strip only, no base filter.
 */
const BASE_PREFIXES: Array<{ prefix: string; baseType: string }> = [
  { prefix: 'gesnmr:', baseType: 'ГЭСНмр' },
  { prefix: 'gesnm:', baseType: 'ГЭСНм' },
  { prefix: 'gesnp:', baseType: 'ГЭСНп' },
  { prefix: 'gesnr:', baseType: 'ГЭСНр' },
  // note: plain gesn: handled separately (namespace strip, no base_type filter)
]

export type NormalizedWorkCode = {
  code: string
  baseType?: string
}

export function normalizeWorkCode(input: string): string {
  return normalizeWorkCodeParts(input).code
}

export function normalizeWorkCodeParts(input: string): NormalizedWorkCode {
  const trimmed = input.trim()
  const lower = trimmed.toLowerCase()

  if (lower.startsWith('ksi:')) {
    return { code: trimmed.slice(4) }
  }

  // Longer collection prefixes first (gesnmr before gesnm)
  for (const { prefix, baseType } of BASE_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return { code: trimmed.slice(prefix.length), baseType }
    }
  }

  if (lower.startsWith('gesn:')) {
    return { code: trimmed.slice(5) }
  }

  return { code: trimmed }
}

type RateRow = {
  code: string
  name: string
  unit: string
  unit_name: string | null
  section: string
  base_type: string
  content_text: string | null
  source_order: string
  source_edition: string
  price_level: string
  effective_date: string | null
  retrieved_at: string
  source_url: string
}

type ResourceRow = {
  resource_type: 'labor' | 'machines' | 'materials'
  resource_code: string
  resource_name: string | null
  unit: string
  qty_per_unit: number
}

function rowToRate(row: RateRow): Rate {
  return {
    code: row.code,
    name: row.name,
    unit: row.unit,
    unit_name: row.unit_name ?? UNIT_NAMES[row.unit],
    section: row.section,
    base_type: row.base_type,
    provenance: {
      source_order: row.source_order,
      source_edition: row.source_edition,
      price_level: row.price_level,
      effective_date: row.effective_date ?? undefined,
      retrieved_at: row.retrieved_at,
      source_url: row.source_url,
    },
  }
}

function pickPreferredRate(rows: RateRow[]): RateRow | undefined {
  if (rows.length === 0) return undefined
  if (rows.length === 1) return rows[0]

  const ranked = [...rows].sort((a, b) => {
    const ia = BASE_TYPE_PRIORITY.indexOf(a.base_type)
    const ib = BASE_TYPE_PRIORITY.indexOf(b.base_type)
    const ra = ia === -1 ? 99 : ia
    const rb = ib === -1 ? 99 : ib
    return ra - rb
  })
  return ranked[0]
}

export function getRateByCode(workCode: string): Rate | null {
  const { code, baseType } = normalizeWorkCodeParts(workCode)
  const db = getDb()

  if (baseType) {
    const row = db
      .prepare('SELECT * FROM rates WHERE code = ? AND base_type = ?')
      .get(code, baseType) as RateRow | undefined
    return row ? rowToRate(row) : null
  }

  const rows = db.prepare('SELECT * FROM rates WHERE code = ?').all(code) as RateRow[]
  const row = pickPreferredRate(rows)
  return row ? rowToRate(row) : null
}

export function searchRates(query: string, fuzzy = false, limit = 20): SearchResult[] {
  const db = getDb()
  const capped = Math.min(Math.max(limit, 1), 100)

  if (fuzzy) {
    const pattern = `%${query.replace(/[%_]/g, '')}%`
    const rows = db
      .prepare(
        `SELECT code, name, unit, base_type FROM rates
         WHERE name LIKE ? OR code LIKE ? OR content_text LIKE ?
         LIMIT ?`,
      )
      .all(pattern, pattern, pattern, capped) as Array<{
      code: string
      name: string
      unit: string
      base_type: string
    }>
    return rows.map((r, i) => ({
      work_code: r.code,
      name: r.name,
      unit: r.unit,
      score: 1 - i * 0.01,
      base_type: r.base_type,
    }))
  }

  const ftsQuery = query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => `"${t.replace(/"/g, '""')}"`)
    .join(' ')

  if (!ftsQuery) return []

  const rows = db
    .prepare(
      `SELECT r.code, r.name, r.unit, r.base_type, bm25(rates_fts) AS score
       FROM rates_fts
       JOIN rates r ON r.rowid = rates_fts.rowid
       WHERE rates_fts MATCH ?
       ORDER BY score
       LIMIT ?`,
    )
    .all(ftsQuery, capped) as Array<{
    code: string
    name: string
    unit: string
    base_type: string
    score: number
  }>

  return rows.map((r) => ({
    work_code: r.code,
    name: r.name,
    unit: r.unit,
    score: r.score,
    base_type: r.base_type,
  }))
}

export function getComposition(workCode: string): Composition | null {
  const rate = getRateByCode(workCode)
  if (!rate) return null

  const db = getDb()
  const rows = db
    .prepare(
      `SELECT resource_type, resource_code, resource_name, unit, qty_per_unit
       FROM resources
       WHERE work_code = ? AND work_base_type = ?
       ORDER BY id`,
    )
    .all(rate.code, rate.base_type) as ResourceRow[]

  const composition: Composition = { labor: [], machines: [], materials: [] }
  for (const row of rows) {
    const item: CompositionItem = {
      resource: row.resource_name ? `${row.resource_code} ${row.resource_name}` : row.resource_code,
      unit: row.unit,
      qty_per_unit: row.qty_per_unit,
    }
    composition[row.resource_type].push(item)
  }
  return composition
}

export function validateCode(workCode: string): ValidateCodeResult {
  const rate = getRateByCode(workCode)
  if (!rate) {
    return { exists: false, is_current: false }
  }
  return {
    exists: true,
    edition: rate.provenance.source_edition,
    is_current: true,
  }
}

export function getManifestFromDb(): Manifest | null {
  const db = getDb()
  const rows = db.prepare('SELECT key, value FROM manifest').all() as Array<{ key: string; value: string }>
  if (rows.length === 0) return null

  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]))
  return {
    edition: map.edition ?? '',
    release_date: map.release_date,
    record_count: Number(map.record_count ?? 0),
    sha256: map.sha256 ?? '',
    ingest_script: map.ingest_script ?? '',
    data_status: (map.data_status as 'sample' | 'full') ?? 'sample',
    generated_at: map.generated_at,
  }
}

export function countRates(): number {
  const db = getDb()
  const row = db.prepare('SELECT count(*) AS c FROM rates').get() as { c: number }
  return row.c
}
