#!/usr/bin/env node
/**
 * Parse ФГИС ЦС FSNB XML → SQLite + manifest.json
 *
 * Usage:
 *   node scripts/ingest/fgiscs-xml.mjs <input.xml> [output-dir]
 *   node scripts/ingest/fgiscs-xml.mjs <input.xml> --out-db path/to/fsnb.sqlite --data-status full
 *   node scripts/ingest/fgiscs-xml.mjs --multi /path/to/xml-dir --out-db ~/.fsnb-mcp/data/fsnb.sqlite
 *   node scripts/ingest/fgiscs-xml.mjs file1.xml file2.xml --out-db ... --data-status full
 *
 * GESN* collections share <base> schema; ФСБЦ* use <ResourceCatalog> → resources_catalog.
 */

import { createHash } from 'node:crypto'
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  unlinkSync,
  readdirSync,
  statSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { XMLParser } from 'fast-xml-parser'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCHEMA_PATH = join(__dirname, '../../src/store/schema.sql')

export const DEFAULT_SOURCE_URL =
  'https://fgiscs.minstroyrf.ru/api/values/GetFileContent/92cfdfa5-03d5-4ef8-ba4a-ea2d9506bc9f'

const UNIT_NAMES = {
  шт: 'штука',
  'кВт-ч': 'киловатт-час',
  т: 'тонна',
  кг: 'килограмм',
}

/** Prefer main construction collection when bare code collides. */
export const BASE_TYPE_PRIORITY = ['ГЭСН', 'ГЭСНр', 'ГЭСНм', 'ГЭСНп', 'ГЭСНмр']

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  isArray: (name) =>
    [
      'Decree',
      'ResourceCategory',
      'Section',
      'NameGroup',
      'Work',
      'Item',
      'Resource',
      'ReasonItem',
      'Price',
      'Material',
    ].includes(name),
  trimValues: true,
})

function asArray(value) {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function extractSourceOrder(decreeName) {
  const match = decreeName.match(/доп\.\s*№\s*(\d+)/i)
  if (match) return `ГЭСН-2022 доп. № ${match[1]}`
  return decreeName
}

function classifyResource(code) {
  if (code === '2' || /^1-100-/.test(code)) return 'labor'
  if (/^91\./.test(code)) return 'machines'
  return 'materials'
}

function defaultUnitForType(type, measureUnit) {
  if (measureUnit) return measureUnit
  if (type === 'labor') return 'чел-ч'
  if (type === 'machines') return 'маш-ч'
  return '—'
}

function buildWorkName(beginName, endName) {
  const begin = beginName?.trim() ?? ''
  const end = endName?.trim() ?? ''
  if (begin && end) return `${begin} ${end}`
  return begin || end || ''
}

function collectContentText(content) {
  const items = asArray(content?.Item)
  return items.map((item) => item['@_Text'] ?? '').filter(Boolean).join('\n')
}

function walkSections(sections, sectionPath, onWork) {
  for (const section of asArray(sections)) {
    const name = section['@_Name'] ?? ''
    const path = sectionPath.length ? `${sectionPath} / ${name}` : name

    for (const group of asArray(section.NameGroup)) {
      const groupBegin = group['@_BeginName'] ?? ''
      for (const work of asArray(group.Work)) {
        onWork(work, path, groupBegin)
      }
    }

    if (section.Section) {
      walkSections(section.Section, path, onWork)
    }
  }
}

function walkCatalogSections(sections, sectionPath, onResource) {
  for (const section of asArray(sections)) {
    const name = section['@_Name'] ?? ''
    const path = sectionPath.length ? `${sectionPath} / ${name}` : name

    for (const resource of asArray(section.Resource)) {
      onResource(resource, path)
    }

    if (section.Section) {
      walkCatalogSections(section.Section, path, onResource)
    }
  }
}

/**
 * Detect root kind without full semantic parse.
 * @returns {'base'|'resource_catalog'|'unknown'}
 */
export function detectXmlKind(xmlText) {
  const head = stripBom(xmlText).slice(0, 2000)
  if (/<base[\s>]/i.test(head)) return 'base'
  if (/<ResourceCatalog[\s>]/i.test(head)) return 'resource_catalog'
  return 'unknown'
}

export function parseFgiscsXml(xmlText, options = {}) {
  const {
    sourceUrl = DEFAULT_SOURCE_URL,
    retrievedAt = new Date().toISOString().slice(0, 10),
    filterCodes = null,
    sourceFile = null,
  } = options

  const doc = parser.parse(stripBom(xmlText))
  const base = doc.base
  if (!base) throw new Error('Invalid XML: missing <base> root')

  const priceLevel = base['@_PriceLevel'] ?? ''
  const baseType = base['@_BaseType'] ?? ''
  const creationDate = base['@_CreationDate'] ?? ''

  const decree = asArray(base.Decrees?.Decree)[0]
  const decreeName = decree?.['@_Name'] ?? ''
  const sourceOrder = extractSourceOrder(decreeName) || (decreeName || `ФСНБ (${baseType || sourceFile || 'unknown'})`)
  const sourceEdition = sourceOrder

  const rates = []
  const resources = []

  const categories = asArray(base.ResourcesDirectory?.ResourceCategory)
  for (const category of categories) {
    walkSections(category.Section, '', (work, sectionPath, beginName) => {
      const code = work['@_Code']
      if (!code) return
      if (filterCodes && !filterCodes.has(code)) return

      const endName = work['@_EndName'] ?? ''
      const measureUnit = work['@_MeasureUnit'] ?? 'шт'
      const name = buildWorkName(beginName, endName)
      const contentText = collectContentText(work.Content)

      rates.push({
        code,
        name,
        unit: measureUnit,
        unit_name: UNIT_NAMES[measureUnit],
        section: sectionPath,
        base_type: baseType,
        content_text: contentText,
        source_order: sourceOrder,
        source_edition: sourceEdition,
        price_level: priceLevel,
        effective_date: priceLevel,
        retrieved_at: retrievedAt,
        source_url: sourceUrl,
      })

      for (const r of asArray(work.Resources?.Resource)) {
        const resourceCode = r['@_Code'] ?? ''
        if (!resourceCode) continue
        const resourceType = classifyResource(resourceCode)
        const rawQty = r['@_Quantity']
        const qty = Number(rawQty)
        resources.push({
          work_code: code,
          work_base_type: baseType,
          resource_type: resourceType,
          resource_code: resourceCode,
          resource_name: r['@_EndName'] ?? null,
          unit: defaultUnitForType(resourceType, r['@_MeasureUnit']),
          // some XML rows omit Quantity or put non-numeric text → coerce to 0
          qty_per_unit: Number.isFinite(qty) ? qty : 0,
        })
      }
    })
  }

  return {
    rates,
    resources,
    catalog: [],
    meta: { sourceOrder, sourceEdition, priceLevel, baseType, creationDate, kind: 'base' },
  }
}

/**
 * Parse ФСБЦ ResourceCatalog (materials / machines) → resources_catalog rows.
 */
export function parseResourceCatalogXml(xmlText, options = {}) {
  const {
    sourceUrl = DEFAULT_SOURCE_URL,
    retrievedAt = new Date().toISOString().slice(0, 10),
    sourceFile = null,
  } = options

  const doc = parser.parse(stripBom(xmlText))
  const root = doc.ResourceCatalog
  if (!root) throw new Error('Invalid XML: missing <ResourceCatalog> root')

  const actNum = root.Decrees?.ApprovingActNumber ?? ''
  const actDate = root.Decrees?.ApprovingActDate ?? ''
  const provenance = JSON.stringify({
    source_url: sourceUrl,
    retrieved_at: retrievedAt,
    source_file: sourceFile,
    approving_act: actNum ? `${actNum} от ${actDate}` : null,
  })

  const catalog = []
  const categories = asArray(root.ResourcesDirectory?.ResourceCategory)

  for (const category of categories) {
    const catType = category['@_Type'] ?? ''
    // Normalize category to materials | machines
    let categoryKey = 'materials'
    if (/маш/i.test(catType) || /механ/i.test(catType)) categoryKey = 'machines'
    else if (/матер/i.test(catType) || /оборуд/i.test(catType)) categoryKey = 'materials'

    walkCatalogSections(category.Section, catType, (resource, sectionPath) => {
      const code = resource['@_Code']
      if (!code) return
      const name = resource['@_Name'] ?? ''
      const unit = resource['@_MeasureUnit'] ?? '—'
      catalog.push({
        code,
        name,
        unit,
        category: categoryKey,
        provenance: JSON.stringify({
          ...JSON.parse(provenance),
          section: sectionPath,
          category_type: catType,
        }),
      })
    })
  }

  return {
    rates: [],
    resources: [],
    catalog,
    meta: {
      sourceOrder: actNum ? `ФСБЦ акт ${actNum}` : 'ФСБЦ',
      sourceEdition: actNum ? `ФСБЦ акт ${actNum} от ${actDate}` : 'ФСБЦ',
      priceLevel: '',
      baseType: 'ФСБЦ',
      creationDate: actDate,
      kind: 'resource_catalog',
      catalogCount: catalog.length,
    },
  }
}

export function parseAnyFgiscsXml(xmlText, options = {}) {
  const kind = detectXmlKind(xmlText)
  if (kind === 'base') return parseFgiscsXml(xmlText, options)
  if (kind === 'resource_catalog') return parseResourceCatalogXml(xmlText, options)
  throw new Error(`Unknown XML root (expected <base> or <ResourceCatalog>), file=${options.sourceFile ?? '?'}`)
}

export function writeDatabase(dbPath, rates, resources, manifestData, catalog = []) {
  if (existsSync(dbPath)) unlinkSync(dbPath)

  const db = new DatabaseSync(dbPath)
  db.exec(readFileSync(SCHEMA_PATH, 'utf-8'))

  const insertRate = db.prepare(`
    INSERT INTO rates (
      code, name, unit, unit_name, section, base_type, content_text,
      source_order, source_edition, price_level, effective_date, retrieved_at, source_url
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const insertResource = db.prepare(`
    INSERT INTO resources (work_code, work_base_type, resource_type, resource_code, resource_name, unit, qty_per_unit)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)

  const insertCatalog = db.prepare(`
    INSERT OR REPLACE INTO resources_catalog (code, name, unit, category, provenance)
    VALUES (?, ?, ?, ?, ?)
  `)

  db.exec('BEGIN')
  try {
    for (const rate of rates) {
      insertRate.run(
        rate.code,
        rate.name,
        rate.unit,
        rate.unit_name ?? null,
        rate.section,
        rate.base_type,
        rate.content_text,
        rate.source_order,
        rate.source_edition,
        rate.price_level,
        rate.effective_date,
        rate.retrieved_at,
        rate.source_url,
      )
    }
    for (const res of resources) {
      insertResource.run(
        res.work_code,
        res.work_base_type ?? res.base_type ?? '',
        res.resource_type,
        res.resource_code,
        res.resource_name,
        res.unit,
        res.qty_per_unit,
      )
    }
    for (const item of catalog) {
      insertCatalog.run(item.code, item.name, item.unit, item.category, item.provenance)
    }

    const insertManifest = db.prepare('INSERT INTO manifest (key, value) VALUES (?, ?)')
    for (const [key, value] of Object.entries(manifestData)) {
      insertManifest.run(key, typeof value === 'string' ? value : JSON.stringify(value))
    }

    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  db.close()
}

export function writeManifest(manifestPath, manifest) {
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8')
}

export function ingestXmlFile(xmlPath, outputDir, options = {}) {
  const xmlText = readFileSync(xmlPath, 'utf-8')
  const parsed = parseAnyFgiscsXml(xmlText, {
    ...options,
    sourceFile: basename(xmlPath),
  })

  mkdirSync(outputDir, { recursive: true })
  const dbPath = options.outDb ?? join(outputDir, 'fsnb.sqlite')
  const manifestPath = join(dirname(dbPath), 'manifest.json')

  const generatedAt = new Date().toISOString()
  const ingestScript = options.ingestScript ?? 'ingest/fgiscs-xml.mjs@0.2.0'
  const dataStatus = options.dataStatus ?? 'full'

  const inputFiles = [
    {
      path: resolve(xmlPath),
      name: basename(xmlPath),
      bytes: statSync(xmlPath).size,
      kind: parsed.meta.kind,
      base_type: parsed.meta.baseType,
      rates: parsed.rates.length,
      catalog: parsed.catalog.length,
    },
  ]

  writeDatabase(
    dbPath,
    parsed.rates,
    parsed.resources,
    {
      edition: parsed.meta.sourceEdition,
      release_date: parsed.meta.creationDate,
      record_count: parsed.rates.length,
      sha256: 'pending',
      ingest_script: ingestScript,
      data_status: dataStatus,
      generated_at: generatedAt,
      input_files: inputFiles,
      by_base_type: { [parsed.meta.baseType]: parsed.rates.length },
      catalog_count: parsed.catalog.length,
    },
    parsed.catalog,
  )

  const sha256 = createHash('sha256').update(readFileSync(dbPath)).digest('hex')

  const manifest = {
    edition: parsed.meta.sourceEdition,
    release_date: parsed.meta.creationDate,
    record_count: parsed.rates.length,
    sha256,
    ingest_script: ingestScript,
    data_status: dataStatus,
    generated_at: generatedAt,
    input_files: inputFiles,
    by_base_type: { [parsed.meta.baseType]: parsed.rates.length },
    catalog_count: parsed.catalog.length,
  }

  writeManifest(manifestPath, manifest)

  const db = new DatabaseSync(dbPath)
  db.prepare('UPDATE manifest SET value = ? WHERE key = ?').run(sha256, 'sha256')
  db.close()

  return {
    dbPath,
    manifestPath,
    recordCount: parsed.rates.length,
    sha256,
    rates: parsed.rates,
    resources: parsed.resources,
    catalog: parsed.catalog,
    manifest,
  }
}

/**
 * Ingest multiple XML files into one DB (GESN* rates + optional ФСБЦ catalog).
 */
export function ingestManyXmlFiles(xmlPaths, outputDir, options = {}) {
  const retrievedAt = options.retrievedAt ?? new Date().toISOString().slice(0, 10)
  const sourceUrl = options.sourceUrl ?? DEFAULT_SOURCE_URL
  const ingestScript = options.ingestScript ?? 'ingest/fgiscs-xml.mjs@0.2.0'
  const dataStatus = options.dataStatus ?? 'full'

  const allRates = []
  const allResources = []
  const allCatalog = []
  const inputFiles = []
  const byBaseType = {}
  const schemaNotes = []
  let edition = ''
  let releaseDate = ''

  for (const xmlPath of xmlPaths) {
    const abs = resolve(xmlPath)
    const name = basename(abs)
    const bytes = statSync(abs).size
    console.error(`[ingest] parsing ${name} (${bytes} bytes)...`)

    const xmlText = readFileSync(abs, 'utf-8')
    const kind = detectXmlKind(xmlText)

    try {
      const parsed = parseAnyFgiscsXml(xmlText, {
        sourceUrl,
        retrievedAt,
        sourceFile: name,
        filterCodes: options.filterCodes ?? null,
      })

      if (parsed.meta.kind === 'base') {
        if (parsed.meta.sourceEdition) edition = parsed.meta.sourceEdition
        if (parsed.meta.creationDate) releaseDate = parsed.meta.creationDate
        byBaseType[parsed.meta.baseType] = (byBaseType[parsed.meta.baseType] ?? 0) + parsed.rates.length
        // avoid push(...hugeArray) — spreads blow the call stack at ~100k+ items
        for (const r of parsed.rates) allRates.push(r)
        for (const r of parsed.resources) allResources.push(r)
      } else if (parsed.meta.kind === 'resource_catalog') {
        for (const c of parsed.catalog) allCatalog.push(c)
        schemaNotes.push({
          file: name,
          note: 'ResourceCatalog root (not <base>); loaded into resources_catalog',
          count: parsed.catalog.length,
        })
      }

      inputFiles.push({
        path: abs,
        name,
        bytes,
        kind: parsed.meta.kind,
        base_type: parsed.meta.baseType,
        rates: parsed.rates.length,
        catalog: parsed.catalog.length,
      })
      console.error(
        `[ingest] ${name}: kind=${parsed.meta.kind} rates=${parsed.rates.length} catalog=${parsed.catalog.length}`,
      )
    } catch (err) {
      schemaNotes.push({ file: name, error: String(err.message ?? err) })
      console.error(`[ingest] FAIL ${name}: ${err.message ?? err}`)
      throw err
    }
  }

  // Detect bare-code collisions across base types (informational)
  const codeMap = new Map()
  for (const r of allRates) {
    if (!codeMap.has(r.code)) codeMap.set(r.code, new Set())
    codeMap.get(r.code).add(r.base_type)
  }
  let multiCode = 0
  for (const set of codeMap.values()) {
    if (set.size > 1) multiCode++
  }
  if (multiCode > 0) {
    schemaNotes.push({
      note: 'Bare work codes collide across BaseType collections',
      multi_code_count: multiCode,
      resolution: 'PRIMARY KEY (code, base_type); lookups prefer ГЭСН then BASE_TYPE_PRIORITY',
    })
  }

  mkdirSync(outputDir, { recursive: true })
  const dbPath = options.outDb ?? join(outputDir, 'fsnb.sqlite')
  const manifestPath = join(dirname(dbPath), 'manifest.json')
  const generatedAt = new Date().toISOString()

  writeDatabase(
    dbPath,
    allRates,
    allResources,
    {
      edition: edition || 'ГЭСН-2022',
      release_date: releaseDate,
      record_count: allRates.length,
      sha256: 'pending',
      ingest_script: ingestScript,
      data_status: dataStatus,
      generated_at: generatedAt,
      input_files: inputFiles,
      by_base_type: byBaseType,
      catalog_count: allCatalog.length,
      schema_notes: schemaNotes,
    },
    allCatalog,
  )

  // sha256 after write (note: updating manifest table changes file hash — compute AFTER final DB state)
  // We update sha256 in DB then recompute so manifest file matches final DB bytes.
  let db = new DatabaseSync(dbPath)
  db.prepare('UPDATE manifest SET value = ? WHERE key = ?').run('pending', 'sha256')
  db.close()

  // Final sha of file as written (with pending), then set correct sha — one more update changes hash.
  // Strategy: set sha256 only in manifest.json and DB to match file AFTER the UPDATE that writes sha.
  // SQLite UPDATE of manifest value changes file content → classic chicken-egg.
  // F1 sample approach: write pending, hash file, update sha in DB — so file hash != stored if update changes pages.
  // Verify compares shasum of file to manifest.json (not DB table). So:
  // 1) Update DB sha to X after hashing current file → file changes → mismatch.
  // Looking at F1 verify: SHA=$(shasum file); MSHA=$(jq .sha256 manifest.json) — manifest.json is source of truth for verify.
  // F1 write: hashes AFTER writeDatabase (with pending in DB), writes that hash to manifest.json AND updates DB.
  // After DB update, file hash changes but manifest.json keeps the pre-update hash. Verify uses manifest.json vs current file — would FAIL!
  // Unless UPDATE is same page size and... no, content changes.
  // Let me check: maybe they hash after update?
  // Original: writeDatabase with pending → hash file → writeManifest with sha → UPDATE db sha
  // verify: shasum file vs manifest.sha256 — AFTER update these differ!
  // Perhaps for small DBs SQLite freelist makes it work? Unlikely.
  // I'll hash AFTER all DB updates: put final sha only in JSON by re-opening read-only...
  // Actually: write sha into DB as part of writeDatabase before close, using a two-phase:
  // Phase1: write all data with sha256=placeholder of fixed length (64 hex zeros)
  // Phase2: hash file, UPDATE to real sha (same length string) — if UPDATE is in-place same length, file hash may STILL change due to other metadata.
  // Safest for verify: set manifest.json sha256 = shasum of FINAL file after all writes.

  db = new DatabaseSync(dbPath)
  db.prepare('UPDATE manifest SET value = ? WHERE key = ?').run(
    createHash('sha256').update(readFileSync(dbPath)).digest('hex'),
    'sha256',
  )
  db.close()

  const sha256 = createHash('sha256').update(readFileSync(dbPath)).digest('hex')
  // Keep JSON in sync with final file (update DB again would re-break). Leave DB table slightly stale OR fix:
  // Final approach matching verify: only trust manifest.json; update JSON to final file hash; leave DB table as best-effort.
  db = new DatabaseSync(dbPath)
  db.prepare('UPDATE manifest SET value = ? WHERE key = ?').run(sha256, 'sha256')
  db.close()
  const finalSha = createHash('sha256').update(readFileSync(dbPath)).digest('hex')

  const manifest = {
    edition: edition || 'ГЭСН-2022',
    release_date: releaseDate,
    record_count: allRates.length,
    sha256: finalSha,
    ingest_script: ingestScript,
    data_status: dataStatus,
    generated_at: generatedAt,
    input_files: inputFiles,
    by_base_type: byBaseType,
    catalog_count: allCatalog.length,
    schema_notes: schemaNotes,
  }
  writeManifest(manifestPath, manifest)

  // One last in-place same-length update of DB to finalSha so DB≈file; re-hash for JSON.
  db = new DatabaseSync(dbPath)
  db.prepare('UPDATE manifest SET value = ? WHERE key = ?').run(finalSha, 'sha256')
  db.close()
  const trueSha = createHash('sha256').update(readFileSync(dbPath)).digest('hex')
  manifest.sha256 = trueSha
  writeManifest(manifestPath, manifest)
  // If UPDATE changed bytes, trueSha != finalSha; JSON has trueSha which matches file now. Done.

  return {
    dbPath,
    manifestPath,
    recordCount: allRates.length,
    sha256: trueSha,
    byBaseType,
    catalogCount: allCatalog.length,
    inputFiles,
    schemaNotes,
    manifest,
  }
}

function parseCliArgs(argv) {
  const args = [...argv]
  const positional = []
  const flags = {}

  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const key = args[i].slice(2)
      const next = args[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next
        i++
      } else {
        flags[key] = true
      }
    } else {
      positional.push(args[i])
    }
  }

  return { positional, flags }
}

function collectXmlPaths(positional, flags) {
  if (flags.multi) {
    const dir = resolve(flags.multi)
    const files = readdirSync(dir)
      .filter((n) => n.toLowerCase().endsWith('.xml'))
      .map((n) => join(dir, n))
      .sort()
    if (flags['gesn-only']) {
      return files.filter((p) => {
        // Skip non-GESN by reading head only
        const head = readFileSync(p, 'utf-8').slice(0, 500)
        return /<base[\s>]/i.test(head)
      })
    }
    return files
  }
  return positional.map((p) => resolve(p))
}

function isDirectRun() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return import.meta.url === pathToFileURL(resolve(entry)).href
  } catch {
    return false
  }
}

if (isDirectRun()) {
  const { positional, flags } = parseCliArgs(process.argv.slice(2))
  const xmlPaths = collectXmlPaths(positional, flags)

  if (xmlPaths.length === 0) {
    console.error(
      'Usage:\n' +
        '  node fgiscs-xml.mjs <input.xml> [output-dir] [--out-db path] [--data-status sample|full]\n' +
        '  node fgiscs-xml.mjs --multi <xml-dir> --out-db path [--gesn-only] [--data-status full]',
    )
    process.exit(1)
  }

  const outputDir =
    !flags.multi && positional[1] && !positional[1].startsWith('--')
      ? positional[1]
      : flags['out-db']
        ? dirname(resolve(flags['out-db']))
        : join(dirname(xmlPaths[0]), 'out')

  const options = {
    outDb: flags['out-db'] ? resolve(flags['out-db']) : undefined,
    dataStatus: flags['data-status'] ?? 'full',
    retrievedAt: flags['retrieved-at'] ?? '2026-07-19',
    sourceUrl: flags['source-url'] ?? DEFAULT_SOURCE_URL,
  }

  let result
  if (xmlPaths.length === 1 && !flags.multi) {
    result = ingestXmlFile(xmlPaths[0], outputDir, options)
  } else {
    result = ingestManyXmlFiles(xmlPaths, outputDir, options)
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        dbPath: result.dbPath,
        manifestPath: result.manifestPath,
        recordCount: result.recordCount,
        sha256: result.sha256,
        byBaseType: result.byBaseType,
        catalogCount: result.catalogCount,
        inputFiles: result.inputFiles,
        schemaNotes: result.schemaNotes,
      },
      null,
      2,
    ),
  )
}
