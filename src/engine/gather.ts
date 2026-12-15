// 入力バリアント → 各 API の呼び出し → SmallEvidence への組み立て（小変異）。
// 各ソースの失敗はそのソースだけに閉じ込め、依存するコードを「評価不可」にする。
import { fetchAlleleByCaid, fetchAlleleByHgvs, fetchAllelesByRsId, genomicHgvs, type RegistryAllele } from '../api/alleleRegistry.ts'
import { fetchClinvarCodon } from '../api/clinvarCodon.ts'
import { fetchErepo, type ErepoClassification } from '../api/erepo.ts'
import { fetchSpliceAi, spliceAiVariant } from '../api/spliceai.ts'
import { fetchTranscriptView, type TranscriptView } from '../api/ensemblViz.ts'
import type { SourceResult } from '../api/http.ts'
import { fetchMyVariant, fetchMyVariantVersion, type MyVariantResult } from '../api/myvariant.ts'
import { fetchEnsemblRelease, fetchVepByHgvs, genomicHgvsFromCoords, spliceAiOf, type VepResult } from '../api/vep.ts'
import { loadCSpec, loadDosageGenes, dosageForGene, cspecForGene } from '../data/reference.ts'
import { SPLICE_LOOKUP_CONSEQUENCES } from './rules.ts'
import { accessionForChrom, genomeFromAccession, queryHgvsOf, type Genome, type ParsedInput } from '../input/parseInput.ts'
import { parseProteinChange, type PopulationData, type SmallEvidence } from './small.ts'
import { selectTranscript, type TranscriptChoice } from './transcript.ts'

/** レポートに必ず載せるデータソース記録。 */
export interface SourceRecord {
  name: string
  status: 'ok' | 'failed'
  fetchedAt: string
  url: string
  /** 配布元の版（gnomAD 2.1.1 など）。取得できなければ null（レポートでは「版不明」と明示する）。 */
  version: string | null
  error?: string
}

export interface SmallAnalysis {
  genome: Genome
  allele: RegistryAllele | null
  genomicHgvs?: string
  /** 他に候補アレルがある（rsID が多アレル部位など） */
  alleleCandidates: number
  vep: SourceResult<VepResult> | null
  choice: TranscriptChoice | null
  evidence: SmallEvidence | null
  /** ERepo の専門家パネル分類（ない場合は ok で空配列） */
  erepo?: SourceResult<ErepoClassification[]>
  /** エクソン構造・ドメイン（可視化用） */
  view?: SourceResult<TranscriptView & { domainError?: string }>
  sources: SourceRecord[]
  /** 入力の表記を書き換えて解決した場合などの説明 */
  notes?: string[]
  /** 解析を続行できなかった理由 */
  fatal?: string
}

const rec = (r: SourceResult<unknown>, version: string | null): SourceRecord => ({
  name: r.source, status: r.status, fetchedAt: r.fetchedAt, url: r.url, version,
  ...(r.status === 'failed' ? { error: r.error } : {}),
})

const NOT_FOUND = /HTTP 404|該当バリアントなし/

/** MyVariant の結果と版情報から、頻度コード用の入力を作る。404 = gnomAD にも ClinVar にも無い = 不在。 */
export function populationFrom(mv: SourceResult<MyVariantResult>, gnomadVersion?: string): SourceResult<PopulationData> {
  if (mv.status === 'ok') {
    const g = mv.data.gnomad
    const pm = mv.data.popmax
    return { ...mv, data: g.source === 'none' || !g.overall ? { present: false, dataset: 'gnomAD', version: gnomadVersion } : { present: true, ...g.overall, popmaxAf: pm?.af, popmaxPop: pm ? `${pm.pop}/${pm.dataset}` : undefined, dataset: g.source, version: gnomadVersion } }
  }
  if (NOT_FOUND.test(mv.error)) return { ...mv, status: 'ok', data: { present: false, dataset: 'gnomAD', version: gnomadVersion } }
  return mv
}

interface AlleleResolution {
  allele: RegistryAllele | null
  candidates: number
  fatal?: string
  rec?: SourceRecord
  /** 表記を書き換えて解決した場合の説明 */
  notes?: string[]
  /** 回復にも失敗した場合に、VEP も試したことを残す記録 */
  extraRecs?: SourceRecord[]
}

/**
 * Allele Registry で解決できなかったときの回復経路。
 * Ensembl VEP は HGVS の解釈が寛容（旧表記や古いバージョンも通る）なので、
 * まず VEP で座標を確定させ、その座標の HGVS.g で Allele Registry を引き直す。
 */
async function recoverViaVep(hgvs: string, genome: Genome, registryError: string): Promise<AlleleResolution> {
  const notes: string[] = []
  let vep = await fetchVepByHgvs(hgvs, genome)
  let used = hgvs

  // 転写産物のバージョンが古いと Allele Registry も VEP も解決できない。
  // バージョンを外すと現行版として解決できるため 1 度だけ試す。
  if (vep.status === 'failed') {
    const unversioned = hgvs.replace(/^((?:NM|NR|XM|XR)_\d+|ENST\d+)\.\d+:/, '$1:')
    if (unversioned !== hgvs) {
      const second = await fetchVepByHgvs(unversioned, genome)
      if (second.status === 'ok') {
        vep = second
        used = unversioned
        notes.push(
          `参照配列 ${hgvs.split(':')[0]} はどちらのデータソースでも解決できなかったため、バージョンを外して現行版として解釈しました。バージョンが変わると c. の番号づけが変わることがあるため、HGVS.c を確認してください`,
        )
      }
    }
  }

  const vepRec = rec(vep, null)
  if (vep.status === 'failed' || !vep.data.coords)
    return {
      allele: null,
      candidates: 0,
      fatal: `ClinGen Allele Registry で解決できません: ${registryError}（Ensembl VEP でも座標を特定できませんでした）`,
      extraRecs: [vepRec],
      notes,
    }

  const acc = accessionForChrom(vep.data.coords.chrom, genome)
  const g = acc ? genomicHgvsFromCoords(vep.data.coords, acc) : undefined
  if (g) {
    const retried = await fetchAlleleByHgvs(g)
    if (retried.status === 'ok') {
      notes.push(`${used} は Allele Registry で解決できなかったため、Ensembl VEP で座標を確定し ${g} として照会し直しました`)
      // 座標確定に使った VEP はこのあと本番の呼び出しで release 付きで記録される。
      // ここで版なしの記録を足すとレポート出力が版不明で止まるため、足さない。
      return { allele: retried.data, candidates: 1, rec: rec(retried, null), notes }
    }
  }

  return {
    allele: null,
    candidates: 0,
    fatal: `ClinGen Allele Registry で解決できません: ${registryError}（Ensembl VEP の座標 ${vep.data.coords.chrom}:${vep.data.coords.pos} でも照会できませんでした）`,
    extraRecs: [vepRec],
    notes,
  }
}

async function resolveAllele(p: ParsedInput, genome: Genome): Promise<AlleleResolution> {
  let r: SourceResult<RegistryAllele | RegistryAllele[]> & { retriedWith?: string }
  // 括弧内の遺伝子名やアミノ酸変化の併記を落とした、照会用の HGVS を使う
  const hgvs = queryHgvsOf(p, genome)
  switch (p.kind) {
    case 'hgvs_c':
      if (!p.transcript) return { allele: null, candidates: 0, fatal: '転写産物（NM_…）付きの HGVS.c を入力してください。ゲノム HGVS・rsID・CAid でも解析できます' }
      if (!hgvs) return { allele: null, candidates: 0, fatal: 'HGVS.c を照会用の表記に組み立てられません' }
      r = await fetchAlleleByHgvs(hgvs)
      break
    case 'hgvs_g':
      if (!hgvs) return { allele: null, candidates: 0, fatal: `染色体 ${p.chrom} を ${genome} の RefSeq アクセッションへ変換できません` }
      r = await fetchAlleleByHgvs(hgvs)
      break
    case 'caid': r = await fetchAlleleByCaid(p.caid); break
    case 'rsid': r = await fetchAllelesByRsId(p.rsId); break
    default: return { allele: null, candidates: 0, fatal: 'この入力は小変異エンジンの対象ではありません' }
  }
  if (r.status === 'failed') {
    // 1 ソースの失敗で解析全体を止めず、VEP 経由での回復を試みる
    if (hgvs) {
      const recovered = await recoverViaVep(hgvs, genome, r.error)
      if (recovered.allele) return recovered
      return { ...recovered, rec: rec(r, null) }
    }
    return { allele: null, candidates: 0, fatal: `ClinGen Allele Registry で解決できません: ${r.error}`, rec: rec(r, null) }
  }
  const list = Array.isArray(r.data) ? r.data : [r.data]
  const notes = r.retriedWith ? [`旧表記のため ${r.retriedWith} として照会しました`] : undefined
  return { allele: list[0], candidates: list.length, rec: rec(r, null), ...(notes ? { notes } : {}) }
}

export async function analyzeSmall(p: ParsedInput, genome: Genome, geneHint?: string, transcriptHint?: string): Promise<SmallAnalysis> {
  const out: SmallAnalysis = { genome, allele: null, alleleCandidates: 0, vep: null, choice: null, evidence: null, sources: [] }
  const res = await resolveAllele(p, genome)
  // Allele Registry は版情報を提供しないため、その旨を版欄に明示する（版欄を空にしない）
  if (res.rec) out.sources.push({ ...res.rec, version: 'API（版情報の提供なし・取得時刻で特定）' })
  for (const r of res.extraRecs ?? []) out.sources.push(r)
  const notes = [...(p.notes ?? []), ...(res.notes ?? [])]
  if (notes.length > 0) out.notes = notes
  out.allele = res.allele
  out.alleleCandidates = res.candidates
  if (!res.allele) return { ...out, fatal: res.fatal }

  // 入力が別アセンブリの NC_ だった場合はそちらを優先する
  const effGenome: Genome = (p.kind === 'hgvs_g' && p.genome) || genome
  out.genome = effGenome
  const g = genomicHgvs(res.allele, effGenome)
  if (!g) return { ...out, fatal: `${effGenome} のゲノム座標を Allele Registry から取得できません` }
  out.genomicHgvs = g
  const acc = g.split(':')[0]
  const chrom = genomeFromAccession(acc)?.chrom
  const mvId = chrom ? `chr${chrom}:${g.split(':')[1]}` : undefined

  const hgvsC = p.kind === 'hgvs_c' ? p : undefined
  const [vep, mv, mvVer, ensRel, dosageFile, cspecFile, erepo] = await Promise.all([
    fetchVepByHgvs(g, effGenome),
    mvId ? fetchMyVariant(mvId, effGenome === 'GRCh38' ? 'hg38' : 'hg19') : Promise.resolve(null),
    fetchMyVariantVersion(),
    fetchEnsemblRelease(effGenome),
    loadDosageGenes(effGenome),
    loadCSpec(),
    fetchErepo(res.allele.caid),
  ])
  // ERepo は VEP 失敗時にも最優先表示できるよう、ここで記録する。分類の版は日付で特定する。
  out.erepo = erepo
  out.sources.push(rec(erepo, erepo.status === 'ok' ? 'ERepo（分類ごとの公開日を併記）' : null))
  out.vep = vep
  out.sources.push(rec(vep, ensRel.status === 'ok' ? `Ensembl release ${ensRel.data.release}` : null))
  if (ensRel.status === 'failed') out.sources.push(rec(ensRel, null))

  const gnomadVersion = mvVer.status === 'ok' ? mvVer.data.gnomadVersion : undefined
  const mvFailed: SourceResult<MyVariantResult> = {
    status: 'failed', source: 'MyVariant.info', url: '', fetchedAt: new Date().toISOString(), error: 'ゲノム座標を MyVariant 形式に変換できません',
  }
  const mvRes = mv ?? mvFailed
  out.sources.push(rec(mvRes, mvVer.status === 'ok' ? `gnomAD ${mvVer.data.gnomadVersion ?? '不明'} / ClinVar ${mvVer.data.clinvarVersion ?? '不明'} / dbNSFP ${mvVer.data.dbnsfpVersion ?? '不明'}` : null))
  if (mvVer.status === 'failed') out.sources.push(rec(mvVer, null))

  if (vep.status === 'failed') return { ...out, fatal: `Ensembl VEP の取得に失敗したため、転写産物への影響を判定できません（${vep.error}）` }

  const gene = geneHint || hgvsC?.gene || res.allele.transcriptAlleles.find((t) => t.geneSymbol)?.geneSymbol
  const cspec = cspecFile.status === 'ok' && gene ? cspecForGene(cspecFile.data, gene) : []
  const choice = selectTranscript(vep.data.transcripts, { gene, userTranscript: transcriptHint ?? hgvsC?.transcript })
  out.choice = choice
  const geneSym = choice?.tc.geneSymbol ?? gene

  // 可視化用（失敗しても判定には影響しない）
  if (choice) {
    out.view = await fetchTranscriptView(choice.tc.transcriptId, effGenome)
    out.sources.push(rec(out.view, ensRel.status === 'ok' ? `Ensembl release ${ensRel.data.release}` : null))
    if (out.view.status === 'ok' && out.view.data.domainError) {
      out.sources.push({ name: 'Ensembl protein features', status: 'failed', fetchedAt: out.view.fetchedAt, url: '', version: null, error: out.view.data.domainError })
    }
  }

  // SpliceAI は Ensembl VEP のプラグインから取得する（1 回のリクエストで済み、
  // 転写産物に付かない場合も他の転写産物の値を流用できる）。
  // Broad の lookup API は、VEP に事前計算値が無く、かつスプライスが論点になる
  // 変異型のときだけ補完として呼ぶ（公開 API の利用上限に配慮する）。
  const vepSplice = choice?.tc.inSilico.spliceAi ?? spliceAiOf(vep.data)
  if (choice && vepSplice && !choice.tc.inSilico.spliceAi) choice.tc.inSilico.spliceAi = vepSplice
  let splice: SourceResult<{ maxDelta: number }> = {
    status: 'failed', source: 'SpliceAI lookup (Broad)', url: '', fetchedAt: new Date().toISOString(),
    error: vepSplice ? 'Ensembl VEP のプラグインから取得済みのため照会していません' : 'この変異型ではスプライス予測を取得していません',
  }
  if (!vepSplice && choice?.tc.consequenceTerms.some((t) => SPLICE_LOOKUP_CONSEQUENCES.includes(t))) {
    const sv = chrom ? spliceAiVariant(chrom, g) : null
    if (sv) {
      const sp = await fetchSpliceAi(effGenome, sv)
      splice = sp
      out.sources.push(rec(sp, sp.status === 'ok' ? `SpliceAI（Broad lookup）distance ${sp.data.distance}, mask 0${sp.data.source ? `, ${sp.data.source}` : ''}` : null))
    } else {
      splice = { ...splice, error: 'SNV 以外は SpliceAI 照会に未対応です' }
    }
  }

  const pc = parseProteinChange(choice?.tc.hgvsp)
  const codon: SourceResult<import('./small.ts').ClinvarCodonVariant[]> =
    pc && geneSym
      ? await fetchClinvarCodon(geneSym, pc.ref, pc.pos, effGenome === 'GRCh38' ? 'hg38' : 'hg19')
      : { status: 'ok', source: 'ClinVar (MyVariant.info)', url: '', fetchedAt: new Date().toISOString(), data: [] }
  if (pc) out.sources.push(rec(codon, mvVer.status === 'ok' ? `ClinVar ${mvVer.data.clinvarVersion ?? '不明'}` : null))

  const dosage: SourceResult<import('../data/convert.ts').DosageEntry | null> =
    dosageFile.status === 'ok' ? { ...dosageFile, data: geneSym ? dosageForGene(dosageFile.data, geneSym) ?? null : null } : dosageFile
  out.sources.push(rec(dosageFile, dosageFile.status === 'ok' ? `Dosage ${dosageFile.data.meta.version ?? '版不明'}（取得 ${dosageFile.data.meta.fetchedAt.slice(0, 10)}）` : null))
  out.sources.push(rec(cspecFile, cspecFile.status === 'ok' ? `CSpec ${cspecFile.data.meta.version ?? '版不明'}（取得 ${cspecFile.data.meta.fetchedAt.slice(0, 10)}）` : null))

  out.evidence = {
    gene: geneSym,
    transcript: choice?.tc ?? null,
    selfId: mvId,
    population: populationFrom(mvRes, gnomadVersion),
    revel: mvRes.status === 'ok'
      ? { ...mvRes, data: mvRes.data.dbnsfp.revel }
      : mvRes.error && NOT_FOUND.test(mvRes.error) ? { ...mvRes, status: 'ok', data: undefined } : mvRes,
    splice,
    clinvarCodon: codon,
    dosage,
    cspec,
  }
  return out
}
