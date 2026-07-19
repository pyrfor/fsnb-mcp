#!/usr/bin/env node
/**
 * Build samples/sample.sqlite from GESNmr.xml (10 real diverse norms).
 */

import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseFgiscsXml, writeDatabase, writeManifest, DEFAULT_SOURCE_URL } from './ingest/fgiscs-xml.mjs'
import { createHash } from 'node:crypto'
import { readFileSync, mkdirSync } from 'node:fs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')

const DEFAULT_XML_CANDIDATES = [
  join(process.env.HOME ?? '', '.fsnb-mcp/src-xml/ГЭСНмр.xml'),
  '/private/tmp/claude-501/-Users-aleksandrgrebeshok--soul/f08c2d65-6725-43cd-92be-02c38215442f/scratchpad/fsnb/download/GESNmr.xml',
]

function resolveDefaultXml() {
  for (const p of DEFAULT_XML_CANDIDATES) {
    try {
      readFileSync(p, { flag: 'r' })
      return p
    } catch {
      /* try next */
    }
  }
  return DEFAULT_XML_CANDIDATES[0]
}

const DEFAULT_XML = resolveDefaultXml()

// First norms + diverse ones (labor-only, machines, materials-heavy)
const SAMPLE_CODES = new Set([
  '01-01-001-01',
  '01-01-001-02',
  '01-01-002-01',
  '01-01-002-05',
  '01-01-002-07',
  '01-01-003-01',
  '02-01-001-01',
  '02-02-001-01',
  '02-02-033-01',
  '02-02-033-03',
])

const PROVENANCE = {
  sourceUrl: DEFAULT_SOURCE_URL,
  retrievedAt: '2026-07-19',
}

export function buildSample(options = {}) {
  const xmlPath = options.xmlPath ?? DEFAULT_XML
  const outDir = options.outDir ?? join(ROOT, 'samples')
  const dbPath = options.dbPath ?? join(outDir, 'sample.sqlite')
  const manifestPath = options.manifestPath ?? join(outDir, 'manifest.json')
  const filterCodes = options.filterCodes ?? SAMPLE_CODES

  const xmlText = readFileSync(xmlPath, 'utf-8')
  const { rates, resources, meta } = parseFgiscsXml(xmlText, {
    ...PROVENANCE,
    filterCodes,
  })

  if (rates.length < 5) {
    throw new Error(`Expected at least 5 sample rates, got ${rates.length}`)
  }

  mkdirSync(outDir, { recursive: true })

  const generatedAt = new Date().toISOString()
  const ingestScript = 'ingest/fgiscs-xml.mjs@0.1.0'

  writeDatabase(dbPath, rates, resources, {
    edition: 'ГЭСН-2022 доп. № 18',
    release_date: meta.creationDate,
    record_count: rates.length,
    sha256: 'pending',
    ingest_script: ingestScript,
    data_status: 'sample',
    generated_at: generatedAt,
  })

  const sha256 = createHash('sha256').update(readFileSync(dbPath)).digest('hex')

  const manifest = {
    edition: 'ГЭСН-2022 доп. № 18',
    release_date: meta.creationDate,
    record_count: rates.length,
    sha256,
    ingest_script: ingestScript,
    data_status: 'sample',
    generated_at: generatedAt,
  }

  writeManifest(manifestPath, manifest)

  return { dbPath, manifestPath, manifest, rates, resources, recordCount: rates.length }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = buildSample()
  console.log(
    JSON.stringify(
      {
        ok: true,
        dbPath: result.dbPath,
        recordCount: result.recordCount,
        codes: result.rates.map((r) => r.code),
        sha256: result.manifest.sha256,
      },
      null,
      2,
    ),
  )
}
