import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { buildSample } from '../scripts/build-sample.mjs'
import {
  handleRateGet,
  handleSearch,
  handleValidateCode,
  handleMeta,
  handleRateComposition,
  resetHandlersDb,
} from '../dist/handlers.js'
import { setDbPathForTests, resetDb } from '../dist/store/db.js'

const XML_PATH =
  '/private/tmp/claude-501/-Users-aleksandrgrebeshok--soul/f08c2d65-6725-43cd-92be-02c38215442f/scratchpad/fsnb/download/GESNmr.xml'

function withTempSample(run) {
  const dir = mkdtempSync(join(tmpdir(), 'fsnb-mcp-'))
  const prevDb = process.env.FSNB_DB
  const prevDataDir = process.env.FSNB_DATA_DIR

  const { dbPath, manifest } = buildSample({
    xmlPath: XML_PATH,
    outDir: dir,
    dbPath: join(dir, 'sample.sqlite'),
    manifestPath: join(dir, 'manifest.json'),
  })

  process.env.FSNB_DB = dbPath
  process.env.FSNB_DATA_DIR = dir
  resetHandlersDb()
  setDbPathForTests(dbPath)

  return run({ dir, dbPath, manifest }).finally(() => {
    if (prevDb === undefined) delete process.env.FSNB_DB
    else process.env.FSNB_DB = prevDb
    if (prevDataDir === undefined) delete process.env.FSNB_DATA_DIR
    else process.env.FSNB_DATA_DIR = prevDataDir
    resetDb()
    resetHandlersDb()
    rmSync(dir, { recursive: true, force: true })
  })
}

test('build-sample produces 10 rates with full provenance', async () => {
  await withTempSample(async ({ dbPath }) => {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    const count = db.prepare('SELECT count(*) AS c FROM rates').get()
    assert.equal(count.c, 10)

    const bad = db
      .prepare(
        `SELECT count(*) AS c FROM rates
         WHERE source_order IS NULL OR source_order = ''
            OR source_url IS NULL OR source_url = ''
            OR retrieved_at IS NULL OR retrieved_at = ''`,
      )
      .get()
    assert.equal(bad.c, 0)
    db.close()
  })
})

test('fsnb_search finds known norm from GESNmr', async () => {
  await withTempSample(async () => {
    const raw = await handleSearch({ query: 'распашной' })
    const results = JSON.parse(raw)
    assert.ok(Array.isArray(results))
    assert.ok(results.length > 0)
    assert.ok(results.some((r) => r.work_code === '01-01-001-01'))
  })
})

test('fsnb_rate_get returns norm by bare code and gesn: prefix', async () => {
  await withTempSample(async () => {
    const bare = JSON.parse(await handleRateGet({ work_code: '01-01-001-01' }))
    assert.equal(bare.work_code, '01-01-001-01')
    assert.match(bare.name, /распашной/i)
    assert.equal(bare.unit, 'шт')
    assert.equal(bare.edition, 'ГЭСН-2022 доп. № 18')

    const prefixed = JSON.parse(await handleRateGet({ work_code: 'gesn:01-01-001-01' }))
    assert.equal(prefixed.work_code, '01-01-001-01')
  })
})

test('fsnb_validate_code rejects non-existent code', async () => {
  await withTempSample(async () => {
    const result = JSON.parse(await handleValidateCode({ work_code: '99-99-999-99' }))
    assert.equal(result.exists, false)
    assert.equal(result.is_current, false)
  })
})

test('fsnb_meta returns manifest with matching sha256', async () => {
  await withTempSample(async ({ dbPath }) => {
    const raw = await handleMeta({})
    const meta = JSON.parse(raw)
    assert.equal(meta.edition, 'ГЭСН-2022 доп. № 18')
    assert.equal(meta.data_status, 'sample')
    assert.ok(meta.legal_basis.includes('fgiscs.minstroyrf.ru'))
    assert.ok(meta.manifest.sha256)

    const fileSha = createHash('sha256').update(readFileSync(dbPath)).digest('hex')
    assert.equal(meta.manifest.sha256, fileSha)
    assert.equal(meta.manifest.record_count, 10)
  })
})

test('fsnb_rate_composition returns labor resources', async () => {
  await withTempSample(async () => {
    const raw = await handleRateComposition({ work_code: '01-01-001-01' })
    const comp = JSON.parse(raw)
    assert.equal(comp.work_code, '01-01-001-01')
    assert.ok(comp.labor.length > 0)
    assert.ok(comp.labor[0].qty_per_unit > 0)
  })
})
