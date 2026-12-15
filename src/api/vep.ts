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
    })),
  }
}

const VEP_FLAGS = 'canonical=1&mane=1&hgvs=1&domains=1&numbers=1&content-type=application/json'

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
  opts?: HttpOptions,
): Promise<SourceResult<VepResult>> {
  await acquire()
  const url = `${ENSEMBL_BASE[genome]}/vep/human/hgvs/${encodeURIComponent(hgvs)}?${VEP_FLAGS}`
  return wrapSource('Ensembl VEP', url, opts, parseVep)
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
