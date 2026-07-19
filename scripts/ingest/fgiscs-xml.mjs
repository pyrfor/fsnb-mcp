#!/usr/bin/env node
/**
 * Parse ФГИС ЦС FSNB XML → SQLite + manifest.json
 *
 * Usage:
 *   node scripts/ingest/fgiscs-xml.mjs <input.xml> [output-dir]
 *   node scripts/ingest/fgiscs-xml.mjs <input.xml> --out-db path/to/fsnb.sqlite --data-status full
 */

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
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

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  isArray: (name) =>
    ['Decree', 'ResourceCategory', 'Section', 'NameGroup', 'Work', 'Item', 'Resource', 'ReasonItem'].includes(
      name,
    ),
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

export function parseFgiscsXml(xmlText, options = {}) {
  const {
    sourceUrl = DEFAULT_SOURCE_URL,
    retrievedAt = new Date().toISOString().slice(0, 10),
    filterCodes = null,
  } = options

  const doc = parser.parse(stripBom(xmlText))
  const base = doc.base
  if (!base) throw new Error('Invalid XML: missing <base> root')

  const priceLevel = base['@_PriceLevel'] ?? ''
  const baseType = base['@_BaseType'] ?? ''
  const creationDate = base['@_CreationDate'] ?? ''

  const decree = asArray(base.Decrees?.Decree)[0]
  const decreeName = decree?.['@_Name'] ?? ''
  const sourceOrder = extractSourceOrder(decreeName)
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
        const resourceType = classifyResource(r['@_Code'])
        resources.push({
          work_code: code,
          resource_type: resourceType,
          resource_code: r['@_Code'],
          resource_name: r['@_EndName'] ?? null,
          unit: defaultUnitForType(resourceType, r['@_MeasureUnit']),
          qty_per_unit: Number(r['@_Quantity'] ?? 0),
        })
      }
    })
  }

  return { rates, resources, meta: { sourceOrder, sourceEdition, priceLevel, baseType, creationDate } }
}

export function writeDatabase(dbPath, rates, resources, manifestData) {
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
    INSERT INTO resources (work_code, resource_type, resource_code, resource_name, unit, qty_per_unit)
    VALUES (?, ?, ?, ?, ?, ?)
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
        res.resource_type,
        res.resource_code,
        res.resource_name,
        res.unit,
        res.qty_per_unit,
      )
    }

    const insertManifest = db.prepare('INSERT INTO manifest (key, value) VALUES (?, ?)')
    for (const [key, value] of Object.entries(manifestData)) {
      insertManifest.run(key, String(value))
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
  const { rates, resources, meta } = parseFgiscsXml(xmlText, options)

  mkdirSync(outputDir, { recursive: true })
  const dbPath = options.outDb ?? join(outputDir, 'fsnb.sqlite')
  const manifestPath = join(dirname(dbPath), 'manifest.json')

  const generatedAt = new Date().toISOString()
  const ingestScript = options.ingestScript ?? 'ingest/fgiscs-xml.mjs@0.1.0'
  const dataStatus = options.dataStatus ?? 'full'

  writeDatabase(dbPath, rates, resources, {
    edition: meta.sourceEdition,
    release_date: meta.creationDate,
    record_count: rates.length,
    sha256: 'pending',
    ingest_script: ingestScript,
    data_status: dataStatus,
    generated_at: generatedAt,
  })

  const sha256 = createHash('sha256').update(readFileSync(dbPath)).digest('hex')

  const manifest = {
    edition: meta.sourceEdition,
    release_date: meta.creationDate,
    record_count: rates.length,
    sha256,
    ingest_script: ingestScript,
    data_status: dataStatus,
    generated_at: generatedAt,
  }

  writeManifest(manifestPath, manifest)

  // Update sha256 in DB manifest table
  const db = new DatabaseSync(dbPath)
  db.prepare('UPDATE manifest SET value = ? WHERE key = ?').run(sha256, 'sha256')
  db.close()

  return { dbPath, manifestPath, recordCount: rates.length, sha256, rates, resources }
}

function parseCliArgs(argv) {
  const args = [...argv]
  const positional = []
  const flags = {}

  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const key = args[i].slice(2)
      flags[key] = args[i + 1] ?? true
      i++
    } else {
      positional.push(args[i])
    }
  }

  return { positional, flags }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { positional, flags } = parseCliArgs(process.argv.slice(2))
  const xmlPath = positional[0]
  if (!xmlPath) {
    console.error('Usage: node fgiscs-xml.mjs <input.xml> [output-dir] [--out-db path] [--data-status sample|full]')
    process.exit(1)
  }

  const outputDir = positional[1] ?? join(dirname(xmlPath), 'out')
  const result = ingestXmlFile(xmlPath, outputDir, {
    outDb: flags['out-db'],
    dataStatus: flags['data-status'] ?? 'full',
    retrievedAt: flags['retrieved-at'] ?? '2026-07-19',
    sourceUrl: flags['source-url'] ?? DEFAULT_SOURCE_URL,
  })

  console.log(JSON.stringify({ ok: true, ...result, rates: result.recordCount }, null, 2))
}
