// ClinGen Allele Registry (reg.clinicalgenome.org)
import { HttpError, wrapSource, type HttpOptions, type SourceResult } from './http.ts'

export const ALLELE_REGISTRY_BASE = 'https://reg.clinicalgenome.org'

export interface GenomicAllele {
  referenceGenome: string // 'GRCh38' | 'GRCh37' | 'NCBI36'
  chromosome: string
  start: number
  end: number
  referenceAllele: string
  allele: string
  hgvs: string[]
}

export interface TranscriptAllele {
  hgvs: string[]
  geneSymbol?: string
  maneSelect: boolean
}

export interface RegistryAllele {
  caid: string
  genomicAlleles: GenomicAllele[]
  transcriptAlleles: TranscriptAllele[]
  rsIds: string[]
  /**
   * gnomAD の variantId（"17-7674220-C-T" 形式）。indel は左寄せ正規化の有無で
   * 表記が変わるため、自前で組み立てずこの相互参照を使う。
   */
  gnomad: { r4?: string; r3?: string; r2?: string }
}

interface RawAllele {
  '@id'?: string
  genomicAlleles?: Array<{
    referenceGenome?: string
    chromosome?: string
    coordinates?: Array<{ start: number; end: number; referenceAllele: string; allele: string }>
    hgvs?: string[]
  }>
  transcriptAlleles?: Array<{
    hgvs?: string[]
    geneSymbol?: string
    MANE?: { maneStatus?: string } | null
  }>
  externalRecords?: {
    dbSNP?: Array<{ rs?: number | string }>
    gnomAD_4?: Array<{ id?: string }>
    gnomAD_3?: Array<{ id?: string }>
    gnomAD_2?: Array<{ id?: string }>
  }
}

export function parseAllele(raw: unknown): RegistryAllele {
  const a = raw as RawAllele
  const id = a['@id'] ?? ''
  const caid = id.split('/').pop() ?? ''
  if (!/^CA\d+$/.test(caid)) throw new Error('Allele Registry: CAid を解釈できません')
  const genomicAlleles: GenomicAllele[] = (a.genomicAlleles ?? []).flatMap((g) => {
    const c = g.coordinates?.[0]
    if (!c || !g.referenceGenome || !g.chromosome) return []
    return [
      {
        referenceGenome: g.referenceGenome,
        chromosome: g.chromosome,
        start: c.start,
        end: c.end,
        referenceAllele: c.referenceAllele,
        allele: c.allele,
        hgvs: g.hgvs ?? [],
      },
    ]
  })
  const transcriptAlleles: TranscriptAllele[] = (a.transcriptAlleles ?? []).map((t) => ({
    hgvs: t.hgvs ?? [],
    geneSymbol: t.geneSymbol,
    maneSelect: t.MANE?.maneStatus === 'MANE Select',
  }))
  const rsIds = (a.externalRecords?.dbSNP ?? []).map((r) => `rs${r.rs}`)
  const xref = (v?: Array<{ id?: string }>) => v?.find((x) => x.id)?.id
  const gnomad = {
    ...(xref(a.externalRecords?.gnomAD_4) ? { r4: xref(a.externalRecords?.gnomAD_4) } : {}),
    ...(xref(a.externalRecords?.gnomAD_3) ? { r3: xref(a.externalRecords?.gnomAD_3) } : {}),
    ...(xref(a.externalRecords?.gnomAD_2) ? { r2: xref(a.externalRecords?.gnomAD_2) } : {}),
  }
  return { caid, genomicAlleles, transcriptAlleles, rsIds, gnomad }
}

/** Allele Registry のエラー応答。HTTP 400 / 500 の本文に入る。 */
export interface RegistryError {
  errorType?: string
  message?: string
  referenceSequence?: string
  givenAllele?: string
  actualAllele?: string
}

/** 失敗から Allele Registry の構造化エラーを取り出す。 */
export function registryErrorOf(e: unknown): RegistryError | undefined {
  if (!(e instanceof HttpError) || !e.body) return undefined
  try {
    const parsed = JSON.parse(e.body) as RegistryError
    return parsed.errorType ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * Allele Registry の失敗を、次に何をすればよいか分かる日本語にする。
 * errorType ごとに原因がはっきり分かれるため、HTTP ステータスだけを見せない。
 */
export function explainRegistryError(e: unknown, query: string): string | undefined {
  const err = registryErrorOf(e)
  if (!err) return undefined
  const detail = err.message ? `（${err.message}）` : ''
  switch (err.errorType) {
    case 'HgvsParsingError':
      return `HGVS 表記を解釈できません: ${query}${detail}。アミノ酸変化の併記・全角文字・余分な空白が含まれていないか確認してください`
    case 'IncorrectReferenceAllele':
      return `入力した塩基が参照配列と一致しません: ${query}（${err.referenceSequence ?? '参照配列'} の該当位置は ${err.actualAllele ?? '?'}、入力は ${err.givenAllele ?? '?'}）。参照配列のバージョン違い、または塩基の取り違えの可能性があります`
    case 'IncorrectHgvsPosition':
      return `指定した位置が参照配列の範囲外です: ${query}${detail}。転写産物の外側（深部の 5' / 3' 領域など）は HGVS.c では指定できないため、HGVS.g（NC_ アクセッション）で入力してください`
    case 'NoConsistentAlignment':
      return `参照配列上の位置を一意に決められません: ${query}${detail}`
    default:
      if (/unknown reference/i.test(err.message ?? ''))
        return `参照配列を認識できません: ${query}${detail}。バージョン付きの RefSeq アクセッション（例 NM_000546.6）で指定してください`
      return `${err.errorType ?? '不明なエラー'}${detail}`
  }
}

const get = (query: string, label: string, opts?: HttpOptions): Promise<SourceResult<RegistryAllele>> =>
  wrapSource('ClinGen Allele Registry', `${ALLELE_REGISTRY_BASE}${query}`, opts, parseAllele, (e) =>
    explainRegistryError(e, label),
  )

/**
 * 旧表記の del / dup に付く塩基（c.806delT の "T"）を落とす。
 * HGVS 2016 以降は非推奨だが臨床では広く使われており、
 * Allele Registry は塩基が参照配列と一致しないと弾く。
 */
export function stripLegacyBases(hgvs: string): string | undefined {
  const stripped = hgvs.replace(/(del|dup)[ACGTUacgtu]+$/, '$1')
  return stripped === hgvs ? undefined : stripped
}

/** 旧表記で失敗したときに引き直したかどうかを呼び出し側へ伝える。 */
export type AlleleLookup = SourceResult<RegistryAllele> & { retriedWith?: string }

export async function fetchAlleleByHgvs(hgvs: string, opts?: HttpOptions): Promise<AlleleLookup> {
  const first = await get(`/allele?hgvs=${encodeURIComponent(hgvs)}`, hgvs, opts)
  if (first.status === 'ok') return first
  // 塩基の併記が原因かは応答を見ても断定できないため、塩基を省ける場合に限り 1 度だけ引き直す
  const retry = stripLegacyBases(hgvs)
  if (!retry) return first
  const second = await get(`/allele?hgvs=${encodeURIComponent(retry)}`, retry, opts)
  return second.status === 'ok' ? { ...second, retriedWith: retry } : first
}

export const fetchAlleleByCaid = (caid: string, opts?: HttpOptions) =>
  get(`/allele/${encodeURIComponent(caid)}`, caid, opts)

/** 1 つの rsID が複数アレル（多アレル部位）に対応しうるため、配列で返す。UI 側で選択させる。 */
export const parseAlleleList = (raw: unknown): RegistryAllele[] => {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('Allele Registry: 該当アレルなし')
  return raw.map(parseAllele)
}

export const fetchAllelesByRsId = (
  rsId: string,
  opts?: HttpOptions,
): Promise<SourceResult<RegistryAllele[]>> =>
  wrapSource(
    'ClinGen Allele Registry',
    `${ALLELE_REGISTRY_BASE}/alleles?dbSNP.rs=${encodeURIComponent(rsId.replace(/^rs/i, ''))}`,
    opts,
    parseAlleleList,
    (e) => explainRegistryError(e, rsId),
  )

/** 指定アセンブリのゲノム HGVS（NC_...）を返す。 */
export function genomicHgvs(allele: RegistryAllele, genome: 'GRCh38' | 'GRCh37'): string | undefined {
  return allele.genomicAlleles.find((g) => g.referenceGenome === genome)?.hgvs[0]
}
