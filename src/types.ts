export type Provenance = {
  source_order: string
  source_edition: string
  price_level: string
  effective_date?: string
  retrieved_at: string
  source_url: string
}

export type Rate = {
  code: string
  name: string
  unit: string
  unit_name?: string
  section: string
  base_type: string
  provenance: Provenance
}

export type CompositionItem = {
  resource: string
  unit: string
  qty_per_unit: number
}

export type Composition = {
  labor: CompositionItem[]
  machines: CompositionItem[]
  materials: CompositionItem[]
}

export type Manifest = {
  edition: string
  release_date?: string
  record_count: number
  sha256: string
  ingest_script: string
  data_status: 'sample' | 'full'
  generated_at?: string
}

export type SearchResult = {
  work_code: string
  name: string
  unit: string
  score: number
  base_type?: string
}

export type RateGetResult = {
  work_code: string
  name: string
  unit: string
  unit_name?: string
  edition: string
  base_cost?: {
    labor?: number
    machine?: number
    material?: number
  }
}

export type ValidateCodeResult = {
  exists: boolean
  edition?: string
  is_current: boolean
  superseded_by?: string
}

export type MetaResult = {
  edition: string
  release_date?: string
  source: string
  coverage: string[]
  legal_basis: string
  manifest: Manifest
  data_status: 'sample' | 'full'
}

export const LEGAL_BASIS =
  'Данные ФСНБ-2022 из официального набора открытых данных ФГИС ЦС (Минстрой России). ' +
  'Использование, включая коммерческое, разрешено при условии ссылки на первоисточник: ' +
  'https://fgiscs.minstroyrf.ru/opendata/7707082071-fsnb. ' +
  'Разработка ПО для автоматизации сметной документации на основе нормативов — ' +
  'письмо Минстроя России от 08.02.2021 №4350-ИТ/09.'

export const SOURCE_PORTAL_URL = 'https://fgiscs.minstroyrf.ru/opendata/7707082071-fsnb'

export const DEFAULT_SOURCE_FILE_URL =
  'https://fgiscs.minstroyrf.ru/api/values/GetFileContent/92cfdfa5-03d5-4ef8-ba4a-ea2d9506bc9f'

export const UNIT_NAMES: Record<string, string> = {
  шт: 'штука',
  'м3': 'кубический метр',
  'м2': 'квадратный метр',
  м: 'метр',
  т: 'тонна',
  кг: 'килограмм',
  'кВт-ч': 'киловатт-час',
}
