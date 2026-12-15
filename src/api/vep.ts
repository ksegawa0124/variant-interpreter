// Ensembl VEP REST (rest.ensembl.org)。15 req/s 制限があるためレートリミッタ経由で呼ぶ。
import { createRateLimiter, wrapSource, type HttpOptions, type SourceResult } from './http.ts'

export const ENSEMBL_BASE = {
  GRCh38: 'https://rest.ensembl.org',
  GRCh37: 'https://grch37.rest.ensembl.org',
} as const
export type Genome = keyof typeof ENSEMBL_BASE

// 公開上限 15 req/s に余裕を持たせて ~10 req/s
const acquire = createRateLimiter(100)

export interface VepTranscriptConsequence {
  transcriptId: string
  geneSymbol?: string
  consequenceTerms: string[]
  impact?: string
  canonical: boolean
  maneSelect?: string
  hgvsc?: string
  hgvsp?: string
  exon?: string
  intron?: string
  proteinStart?: number
  aminoAcids?: string
  /** 例: "Cgg/Tgg"（変化した塩基が大文字） */
  codons?: string
  domains: Array<{ db: string; name: string }>
  /** VEP のプラグインが返す in silico 予測（この転写産物に対応づけた値） */
  inSilico: InSilicoScores
}

/** SpliceAI の delta score。バリアント単位の予測なので転写産物に依らない。 */
export interface SpliceScores {
  /** Broad の lookup API は最大値しか返さないため、成分は任意 */
  dsAG?: number
  dsAL?: number
  dsDG?: number
  dsDL?: number
  /** 4 つのうち最大値。PP3 / BP4 / BP7 のスプライス判定で使う */
  maxDelta: number
  gene?: string
  /** どこから取得したスコアか（レポートに明記する） */
  provider: 'ensembl-vep' | 'broad'
}

/** VEP プラグインから取り出した in silico スコア。閾値判定はここでは行わない。 */
export interface InSilicoScores {
  /** REVEL（dbNSFP）。Ensembl_transcriptid で対象転写産物に対応づけた値 */
  revel?: number
  /** 転写産物へ対応づけられず最大値を採った場合 true */
  revelAmbiguous?: boolean
  bayesDel?: number
  phyloP100way?: number
  gerp?: number
  /** Ensembl EPO 由来の保存性スコア（アセンブリ依存のため補助的に使う） */
  ensemblConservation?: number
  cadd?: number
  alphaMissense?: number
  alphaMissenseClass?: string
  spliceAi?: SpliceScores
  maxEntScan?: { ref: number; alt: number; diff: number }
  /** dbscSNV。ada / rf とも 0〜1 で、高いほどスプライスに影響 */
  adaScore?: number
  rfScore?: number
}

/** VEP が返すゲノム座標。Allele Registry で解決できないときの代替に使う。 */
export interface VepCoords {
  chrom: string
  /** 1-based。挿入では start = end + 1 で返るため、小さいほうを pos とする */
  pos: number
  start: number
  end: number
  ref: string
  alt: string
}

export interface VepResult {
  input: string
  assemblyName?: string
  mostSevereConsequence?: string
  transcripts: VepTranscriptConsequence[]
  coords?: VepCoords
}

interface RawTc {
  transcript_id: string
  gene_symbol?: string
  consequence_terms?: string[]
  impact?: string
  canonical?: number
  mane_select?: string
  hgvsc?: string
  hgvsp?: string
  exon?: string
  intron?: string
  protein_start?: number
  amino_acids?: string
  codons?: string
  domains?: Array<{ db: string; name: string }>
  // --- in silico プラグイン
  spliceai?: {
    SYMBOL?: string
    DS_AG?: number
    DS_AL?: number
    DS_DG?: number
    DS_DL?: number
  }
  alphamissense?: { am_class?: string; am_pathogenicity?: number }
  cadd_phred?: number
  conservation?: number
  maxentscan_ref?: number
  maxentscan_alt?: number
  maxentscan_diff?: number
  ada_score?: number
  rf_score?: number
  // dbNSFP は転写産物ごとの値をカンマ区切りで返す（"." は欠測）
  revel_score?: number | string
  bayesdel_addaf_score?: number | string
  phylop100way_vertebrate?: number | string
  'gerp++_rs'?: number | string
  ensembl_transcriptid?: string
}

/**
 * dbNSFP の "0.934,.,0.12" 形式を分解する。"." は欠測、
 * 存在しない列を指定した場合 VEP は "invalid_field" を返す（エラーにはならない）。
 */
function dbnsfpValues(v: number | string | undefined): number[] {
  if (v === undefined) return []
  if (typeof v === 'number') return Number.isFinite(v) ? [v] : []
  if (v === 'invalid_field') return []
  return v.split(',').map((x) => Number(x.trim()))
}

/**
 * dbNSFP のカンマ区切り値から対象転写産物の値を取り出す。
 * Ensembl_transcriptid と並びが一致するため、それで対応づける。
 * 対応づけられない場合は有効値の最大値を返し、値が割れていれば ambiguous を立てる。
 */
export function dbnsfpForTranscript(
  raw: number | string | undefined,
  transcriptIds: string | undefined,
  transcriptId: string | undefined,
): { value?: number; ambiguous?: boolean } {
  const values = dbnsfpValues(raw)
  const finite = values.filter((n) => Number.isFinite(n))
  if (finite.length === 0) return {}
  const bare = transcriptId?.split('.')[0]
  if (bare && transcriptIds && transcriptIds !== 'invalid_field') {
    const ids = transcriptIds.split(',').map((x) => x.trim().split('.')[0])
    const hit = values[ids.indexOf(bare)]
    if (hit !== undefined && Number.isFinite(hit)) return { value: hit }
  }
  const max = Math.max(...finite)
  return new Set(finite).size > 1 ? { value: max, ambiguous: true } : { value: max }
}

/** VEP の spliceai オブジェクトを正規化する。4 つとも無ければスコアなし。 */
export function spliceScoresFrom(s: RawTc['spliceai']): SpliceScores | undefined {
  if (!s) return undefined
  if ([s.DS_AG, s.DS_AL, s.DS_DG, s.DS_DL].every((v) => typeof v !== 'number')) return undefined
  const n = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  const [ag, al, dg, dl] = [n(s.DS_AG), n(s.DS_AL), n(s.DS_DG), n(s.DS_DL)]
  return {
    dsAG: ag, dsAL: al, dsDG: dg, dsDL: dl,
    maxDelta: Math.max(ag, al, dg, dl),
    ...(s.SYMBOL ? { gene: s.SYMBOL } : {}),
    provider: 'ensembl-vep',
  }
}

/** transcript_consequence から in silico スコアを取り出す。 */
export function inSilicoFrom(t: RawTc): InSilicoScores {
  const out: InSilicoScores = {}
  const ids = t.ensembl_transcriptid
  const revel = dbnsfpForTranscript(t.revel_score, ids, t.transcript_id)
  if (revel.value !== undefined) out.revel = revel.value
  if (revel.ambiguous) out.revelAmbiguous = true
  const bayesDel = dbnsfpForTranscript(t.bayesdel_addaf_score, ids, t.transcript_id).value
  if (bayesDel !== undefined) out.bayesDel = bayesDel
  const phyloP = dbnsfpForTranscript(t.phylop100way_vertebrate, ids, t.transcript_id).value
  if (phyloP !== undefined) out.phyloP100way = phyloP
  const gerp = dbnsfpForTranscript(t['gerp++_rs'], ids, t.transcript_id).value
  if (gerp !== undefined) out.gerp = gerp
  if (typeof t.cadd_phred === 'number') out.cadd = t.cadd_phred
  if (typeof t.conservation === 'number') out.ensemblConservation = t.conservation
  if (typeof t.alphamissense?.am_pathogenicity === 'number') out.alphaMissense = t.alphamissense.am_pathogenicity
  if (t.alphamissense?.am_class) out.alphaMissenseClass = t.alphamissense.am_class
  const splice = spliceScoresFrom(t.spliceai)
  if (splice) out.spliceAi = splice
  if (typeof t.maxentscan_ref === 'number' && typeof t.maxentscan_alt === 'number') {
    out.maxEntScan = {
      ref: t.maxentscan_ref,
      alt: t.maxentscan_alt,
      diff: typeof t.maxentscan_diff === 'number' ? t.maxentscan_diff : t.maxentscan_ref - t.maxentscan_alt,
    }
  }
  if (typeof t.ada_score === 'number') out.adaScore = t.ada_score
  if (typeof t.rf_score === 'number') out.rfScore = t.rf_score
  return out
}

const COMPLEMENT: Record<string, string> = { A: 'T', T: 'A', G: 'C', C: 'G', U: 'A', N: 'N' }

/** 逆相補鎖。VEP は HGVS.c 入力の allele_string を転写産物の向きで返すため必要。 */
export function reverseComplement(seq: string): string {
  if (seq === '' || seq === '-') return seq
  return [...seq.toUpperCase()].reverse().map((b) => COMPLEMENT[b] ?? b).join('')
}

export function parseVep(raw: unknown): VepResult {
  const arr = raw as Array<{
    input?: string
    assembly_name?: string
    most_severe_consequence?: string
    transcript_consequences?: RawTc[]
    seq_region_name?: string
    start?: number
    end?: number
    strand?: number
    allele_string?: string
  }>
  const r = arr?.[0]
  if (!r) throw new Error('VEP: 結果が空です')
  // HGVS.c を入力するとマイナス鎖では allele_string が転写産物の向きで返るため、
  // ゲノム表記に合わせて逆相補へ直す（2026-12-15 に TP53 の SNV / del / ins で実測）
  let coords: VepCoords | undefined
  if (r.seq_region_name && r.start !== undefined) {
    const [rawRef = '', rawAlt = ''] = (r.allele_string ?? '').split('/')
    const minus = r.strand === -1
    const end = r.end ?? r.start
    coords = {
      chrom: r.seq_region_name,
      pos: Math.min(r.start, end),
      start: r.start,
      end,
      ref: minus ? reverseComplement(rawRef) : rawRef,
      alt: minus ? reverseComplement(rawAlt) : rawAlt,
    }
  }
  return {
    input: r.input ?? '',
    assemblyName: r.assembly_name,
    mostSevereConsequence: r.most_severe_consequence,
    ...(coords ? { coords } : {}),
    transcripts: (r.transcript_consequences ?? []).map((t) => ({
      transcriptId: t.transcript_id,
      geneSymbol: t.gene_symbol,
      consequenceTerms: t.consequence_terms ?? [],
      impact: t.impact,
      canonical: t.canonical === 1,
      maneSelect: t.mane_select,
      hgvsc: t.hgvsc,
      hgvsp: t.hgvsp,
      exon: t.exon,
      intron: t.intron,
      proteinStart: t.protein_start,
      aminoAcids: t.amino_acids,
      codons: t.codons,
      domains: t.domains ?? [],
      inSilico: inSilicoFrom(t),
    })),
  }
}

/**
 * SpliceAI は転写産物ではなくバリアントに対する予測なので、
 * 選択した転写産物に付いていなければ他の転写産物のものを流用してよい。
 */
export function spliceAiOf(vep: VepResult): SpliceScores | undefined {
  for (const t of vep.transcripts) if (t.inSilico.spliceAi) return t.inSilico.spliceAi
  return undefined
}

const VEP_FLAGS = 'canonical=1&mane=1&hgvs=1&domains=1&numbers=1&content-type=application/json'

/**
 * in silico 予測プラグイン。GRCh38 / GRCh37 の両エンドポイントで使えることを実測で確認した。
 * VEP 側でまとめて取得することで、
 * - Broad の SpliceAI lookup API（接続が不安定）に依存しなくてよくなる
 * - REVEL / phyloP / GERP を MyVariant.info とは独立に取得できる
 * - AlphaMissense・CADD・MaxEntScan・dbscSNV を追加の根拠として使える
 *
 * dbNSFP の列名は dbNSFP のドキュメントに準拠する。存在しない列を指定しても
 * VEP はエラーにせず "invalid_field" を返す。Ensembl_transcriptid は
 * カンマ区切り値を転写産物へ対応づけるために必須。
 */
const DBNSFP_FIELDS = ['REVEL_score', 'BayesDel_addAF_score', 'phyloP100way_vertebrate', 'GERP++_RS', 'Ensembl_transcriptid']

export const VEP_INSILICO_FLAGS =
  'SpliceAI=1&AlphaMissense=1&CADD=1&Conservation=1&MaxEntScan=1&dbscSNV=1' +
  `&dbNSFP=${DBNSFP_FIELDS.map(encodeURIComponent).join(',')}`

/**
 * VEP の座標から HGVS.g を組み立てる。Allele Registry は HGVS.c より HGVS.g に
 * 寛容なため、HGVS.c で解決できなかったときの引き直しに使う。
 */
export function genomicHgvsFromCoords(c: VepCoords, accession: string): string | undefined {
  const ref = c.ref === '-' ? '' : c.ref
  const alt = c.alt === '-' ? '' : c.alt
  if (ref === '' && alt === '') return undefined
  // 挿入は VEP の慣習で start = end + 1
  if (ref === '') return `${accession}:g.${c.end}_${c.start}ins${alt}`
  const span = c.start === c.end ? `${c.start}` : `${c.start}_${c.end}`
  if (alt === '') return `${accession}:g.${span}del`
  if (ref.length === 1 && alt.length === 1) return `${accession}:g.${c.start}${ref}>${alt}`
  return `${accession}:g.${span}delins${alt}`
}

export async function fetchVepByHgvs(
  hgvs: string,
  genome: Genome = 'GRCh38',
  opts?: HttpOptions & { inSilico?: boolean },
): Promise<SourceResult<VepResult>> {
  await acquire()
  const flags = opts?.inSilico === false ? VEP_FLAGS : `${VEP_FLAGS}&${VEP_INSILICO_FLAGS}`
  const url = `${ENSEMBL_BASE[genome]}/vep/human/hgvs/${encodeURIComponent(hgvs)}?${flags}`
  // プラグインを付けると indel では応答が 30 秒を超えることがあるため長めに取る
  return wrapSource('Ensembl VEP', url, { timeoutMs: 90000, ...opts }, parseVep)
}

export interface EnsemblVersion {
  release: number
}

/** レポートへ記録する Ensembl release を取得する。 */
export async function fetchEnsemblRelease(
  genome: Genome = 'GRCh38',
  opts?: HttpOptions,
): Promise<SourceResult<EnsemblVersion>> {
  await acquire()
  const url = `${ENSEMBL_BASE[genome]}/info/data?content-type=application/json`
  return wrapSource('Ensembl release', url, opts, (raw) => {
    const releases = (raw as { releases?: number[] }).releases
    if (!releases?.length) throw new Error('Ensembl: release を取得できません')
    return { release: Math.max(...releases) }
  })
}
