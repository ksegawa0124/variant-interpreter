// gnomAD 公式 GraphQL API — 集団頻度（BA1 / BS1 / PM2 / BS2 の一次ソース）。
// CORS: Access-Control-Allow-Origin: *（2026-12-15 実測）
//
// MyVariant.info の gnomAD インデックスは v2.1.1 のままで最新に追随しないため、
// 頻度はこちらを優先し、取得できなかったときだけ MyVariant にフォールバックする。
//
// ClinGen の VCEP は BA1 / BS1 / PM2 の閾値を「GroupMax Filtering Allele Frequency
// （FAF95: 集団別頻度の 95% 信頼区間下限の最大値）」で定義している。生の頻度を使うと
// 観測数の少ない稀な病的バリアントに BS1 が誤って付くため、判定には faf95 を用いる。
import { wrapSource, type HttpOptions, type SourceResult } from './http.ts'
import type { Genome } from '../input/parseInput.ts'

const ENDPOINT = 'https://gnomad.broadinstitute.org/api'

/** アセンブリごとの既定データセット（2026-12-15 時点で API が受け付ける値）。 */
export const GNOMAD_DATASET: Record<Genome, 'gnomad_r4' | 'gnomad_r2_1'> = {
  GRCh38: 'gnomad_r4',
  GRCh37: 'gnomad_r2_1',
}

/** データセット ID から利用者に見せる版表記へ。 */
export const GNOMAD_VERSION: Record<string, string> = {
  gnomad_r4: 'v4.1（joint exome+genome）',
  gnomad_r2_1: 'v2.1.1',
}

export interface GnomadFrequency {
  variantId: string
  dataset: string
  /** gnomAD に収載されていたか（未収載は「頻度 0」として扱う） */
  present: boolean
  /** 全体頻度（v4 は joint、v2 は exome+genome の合算） */
  af: number
  ac: number
  an: number
  homozygotes: number
  /** 祖先集団別の最大「生の」頻度。表示用で、判定には使わない */
  grpmaxAf?: number
  grpmaxPop?: string
  /** GroupMax Filtering AF（95%）。BA1 / BS1 / PM2 の判定に使う */
  faf95?: number
  faf95Pop?: string
  /** faf95 を joint / exome / genome のどれから採ったか */
  faf95Basis?: 'joint' | 'exome' | 'genome'
  href: string
}

/** v4 は exome/genome を統合した joint を持つ。v2.1 は持たない。 */
const FIELDS = `ac an af homozygote_count faf95 { popmax popmax_population } populations { id ac an }`
const query = (dataset: string) => `
query VariantFreq($variantId: String!, $dataset: DatasetId!) {
  variant(variantId: $variantId, dataset: $dataset) {
    variant_id
    ${dataset === 'gnomad_r4' ? 'joint { ac an homozygote_count faf95 { popmax popmax_population } }' : ''}
    exome { ${FIELDS} }
    genome { ${FIELDS} }
  }
}`

/** 祖先集団の主要 ID（性別・下位区分の派生 ID は除外する）。 */
const ANCESTRY = new Set(['afr', 'amr', 'asj', 'eas', 'fin', 'mid', 'nfe', 'sas', 'ami', 'remaining', 'oth'])

/** grpmax（表示用の生頻度）に必要とする最小アレル数。 */
export const GRPMAX_MIN_AN = 2000

interface Faf95 { popmax?: number | null; popmax_population?: string | null }
interface CoverageSet {
  ac?: number | null
  an?: number | null
  af?: number | null
  homozygote_count?: number | null
  faf95?: Faf95 | null
  populations?: Array<{ id: string; ac: number; an: number }> | null
}
interface Raw {
  data?: { variant?: { variant_id?: string; joint?: CoverageSet; exome?: CoverageSet; genome?: CoverageSet } | null }
  errors?: Array<{ message?: string }>
}

const NOT_FOUND = /not\s*found/i

export function summarize(
  variantId: string,
  dataset: string,
  v: { joint?: CoverageSet; exome?: CoverageSet; genome?: CoverageSet } | null,
): GnomadFrequency {
  const href = `https://gnomad.broadinstitute.org/variant/${variantId}?dataset=${dataset}`
  if (!v) return { variantId, dataset, present: false, af: 0, ac: 0, an: 0, homozygotes: 0, href }
  const { joint, exome, genome } = v
  const ac = joint?.ac ?? (exome?.ac ?? 0) + (genome?.ac ?? 0)
  const an = joint?.an ?? (exome?.an ?? 0) + (genome?.an ?? 0)
  const homozygotes = joint?.homozygote_count ?? (exome?.homozygote_count ?? 0) + (genome?.homozygote_count ?? 0)

  // 集団別の生頻度（exome と genome を合算してから集団ごとに比較する）
  const pops = new Map<string, { ac: number; an: number }>()
  for (const set of [exome, genome]) {
    for (const p of set?.populations ?? []) {
      if (!ANCESTRY.has(p.id)) continue
      const cur = pops.get(p.id) ?? { ac: 0, an: 0 }
      pops.set(p.id, { ac: cur.ac + p.ac, an: cur.an + p.an })
    }
  }
  let grpmax: { af: number; pop: string } | undefined
  for (const [id, x] of pops) {
    if (x.an < GRPMAX_MIN_AN) continue
    const af = x.ac / x.an
    if (!grpmax || af > grpmax.af) grpmax = { af, pop: id }
  }

  // FAF は joint を最優先。無ければ exome / genome のうち大きい方を使う
  let faf: { value: number; pop?: string; basis: 'joint' | 'exome' | 'genome' } | undefined
  for (const [basis, set] of [['joint', joint], ['exome', exome], ['genome', genome]] as const) {
    const value = set?.faf95?.popmax
    if (typeof value !== 'number') continue
    if (basis === 'joint') {
      faf = { value, basis, ...(set?.faf95?.popmax_population ? { pop: set.faf95.popmax_population } : {}) }
      break
    }
    if (!faf || value > faf.value) faf = { value, basis, ...(set?.faf95?.popmax_population ? { pop: set.faf95.popmax_population } : {}) }
  }

  return {
    variantId, dataset, present: an > 0, ac, an, homozygotes,
    af: an > 0 ? ac / an : 0,
    ...(grpmax ? { grpmaxAf: grpmax.af, grpmaxPop: grpmax.pop } : {}),
    ...(faf ? { faf95: faf.value, faf95Basis: faf.basis, ...(faf.pop ? { faf95Pop: faf.pop } : {}) } : {}),
    href,
  }
}

/**
 * gnomAD の variantId（"17-7674220-C-T" 形式）で頻度を取得する。
 * 未収載（Variant not found）は失敗ではなく「頻度 0」として返す。
 */
export async function fetchGnomadFrequency(
  variantId: string,
  genome: Genome = 'GRCh38',
  opts?: HttpOptions,
): Promise<SourceResult<GnomadFrequency>> {
  const dataset = GNOMAD_DATASET[genome]
  return wrapSource(
    'gnomAD',
    ENDPOINT,
    {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: query(dataset), variables: { variantId, dataset } }),
      timeoutMs: 30000,
      ...opts,
    },
    (raw) => {
      const r = raw as Raw
      const msg = r.errors?.map((e) => e.message).filter(Boolean).join('; ')
      if (msg && !NOT_FOUND.test(msg)) throw new Error(`gnomAD: ${msg}`)
      return summarize(variantId, dataset, r.data?.variant ?? null)
    },
  )
}

/** SNV の variantId を座標から組み立てる（indel には使わない）。 */
export function snvVariantId(chrom: string, pos: number, ref: string, alt: string): string | null {
  if (ref.length !== 1 || alt.length !== 1 || !/^[ACGT]$/.test(ref) || !/^[ACGT]$/.test(alt)) return null
  return `${chrom.replace(/^chr/i, '')}-${pos}-${ref}-${alt}`
}
