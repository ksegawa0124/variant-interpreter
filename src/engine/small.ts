// SmallNV エンジン：エビデンス入力 → コードごとの判定 → 点数 → 分類。
// 閾値・点数・分類境界は rules.ts の宣言を参照する。ネットワークには依存しない純粋関数。
import type { SourceResult } from '../api/http.ts'
import type { VepTranscriptConsequence } from '../api/vep.ts'
import type { CSpecCode, CSpecDoc, DosageEntry } from '../data/convert.ts'
import {
  BP7_CONSEQUENCES, BP7_CONSERVATION, CSPEC_STRENGTH, INFRAME_CONSEQUENCES, PP3_MAX_STRENGTH,
  LOF_CONSEQUENCES, PM1_DOMAIN_DBS, SMALL_CODES, SPLICE_REGION_CONSEQUENCES, STANDALONE_CODE,
  STRENGTH_LABEL, STRENGTH_POINTS, THRESHOLDS, capStrength, classifyPoints, strongerOf,
  type ClassTier, type Strength,
} from './rules.ts'
import { inSilicoLines } from './insilico.ts'
import type { InSilicoScores } from '../api/vep.ts'

// ---------- 入力 ----------

export interface PopulationData {
  /** gnomAD に該当バリアントがあったか */
  present: boolean
  af?: number
  /** 大陸別集団の最大「生の」頻度。faf95 が無いときの代用 */
  popmaxAf?: number
  popmaxPop?: string
  hom?: number
  an?: number
  /**
   * GroupMax Filtering AF（95%）。ClinGen の VCEP が頻度閾値を定義する指標で、
   * 取得できていればこれを BA1 / BS1 / PM2 の判定に使う。
   */
  faf95?: number
  faf95Pop?: string
  faf95Basis?: string
  /** 例: gnomad_genome */
  dataset: string
  /** 例: 2.1.1（頻度系コードに必ず併記する） */
  version?: string
}

export interface ClinvarCodonVariant {
  /** 置換後アミノ酸（3 文字） */
  alt: string
  /** 審査基準ありで P/LP */
  plp: boolean
  /** 審査基準ありで B/LB */
  blb: boolean
  /** MyVariant の _id（ゲノム HGVS）。入力自身の除外に使う */
  id: string
  clinvarId?: number
}

export interface SmallEvidence {
  gene?: string
  transcript: VepTranscriptConsequence | null
  /** 入力バリアント自身のゲノム HGVS 由来 ID（PS1/PM5 で自身を除外する） */
  selfId?: string
  population: SourceResult<PopulationData>
  revel: SourceResult<number | undefined>
  splice: SourceResult<{ maxDelta: number }>
  clinvarCodon: SourceResult<ClinvarCodonVariant[]>
  dosage: SourceResult<DosageEntry | null>
  cspec: CSpecDoc[]
}

// ---------- 出力 ----------

export type EvalState =
  | 'met' // 該当
  | 'not_met' // 評価した上で非該当
  | 'not_applicable' // このバリアント型には適用しない
  | 'no_evidence' // 取得できたがエビデンスが無い
  | 'not_evaluable' // 取得失敗等で評価できない
  | 'candidate' // 候補（人が確認して採用）
  | 'manual' // 人が入力

export interface CSpecOverride {
  specId: string
  specLabel: string
  kind: 'strength' | 'not_applicable' | 'threshold_unverified' | 'ambiguous'
  from?: Strength
  to?: Strength
  message: string
}

export interface CodeEvaluation {
  id: string
  state: EvalState
  /** 自動判定時点の（CSpec 上書き後の）強度 */
  strength: Strength
  reason: string
  /** 画面に併記する補足（gnomAD の版など） */
  notes: string[]
  override?: CSpecOverride
  /** VCEP 仕様で適用不可（採点しない） */
  vcepNotApplicable: boolean
  /** 参照したデータソース */
  sources: string[]
}

export interface ManualInput {
  met: boolean
  strength?: Strength
}
export type ManualMap = Record<string, ManualInput>

export interface ScoredCode {
  id: string
  counted: boolean
  strength: Strength
  points: number
}

export interface SmallResult {
  evaluations: CodeEvaluation[]
  scored: ScoredCode[]
  pathogenicPoints: number
  benignPoints: number
  total: number
  classification: ClassTier['label']
  /** BA1 などの単独基準で確定した場合の説明 */
  standaloneApplied: boolean
  warnings: string[]
  /** 評価不可のコード（暫定分類の注意喚起に使う） */
  notEvaluable: string[]
  /**
   * 自動判定では成立しなかった（または VCEP で適用不可の）コードを人が採用したもの。
   * 対応する警告文は warnings にも入る（レポート用）。画面ではカード側に出す。
   */
  overrides: { auto: string[]; vcep: string[]; warnings: string[] }
}

// ---------- ヘルパ ----------

const pct = (x: number) => `${(x * 100).toPrecision(3)}%`
const fmtAf = (x: number) => (x === 0 ? '0' : x < 0.0001 ? x.toExponential(2) : x.toPrecision(3))

function freqNote(p: PopulationData): string[] {
  const n = [`gnomAD ${p.version ?? '版不明'}（${p.dataset}）`]
  if (p.faf95 !== undefined) n.push(`GroupMax Filtering AF 95% ${fmtAf(p.faf95)}${p.faf95Pop ? `（${p.faf95Pop}）` : ''}${p.faf95Basis ? ` / ${p.faf95Basis} 由来` : ''}`)
  if (p.af !== undefined) n.push(`全体頻度 ${fmtAf(p.af)}${p.an ? `（AN ${p.an.toLocaleString('en-US')}）` : ''}`)
  if (p.popmaxAf !== undefined) n.push(`集団最大の生頻度 ${fmtAf(p.popmaxAf)}${p.popmaxPop ? `（${p.popmaxPop}）` : ''}`)
  return n
}

/**
 * 頻度コードの判定に使う値。
 * ClinGen の VCEP は閾値を GroupMax Filtering AF（faf95）で定義しているため、
 * 取得できていれば faf95 を使う。無ければ生の頻度（全体と集団最大のうち高い方）で代用する。
 */
function maxFreq(p: PopulationData): { af: number; label: string; filtering: boolean } {
  if (p.faf95 !== undefined)
    return { af: p.faf95, label: `GroupMax Filtering AF 95%（${p.faf95Pop ?? '集団不明'}）`, filtering: true }
  const overall = p.af ?? 0
  if (p.popmaxAf !== undefined && p.popmaxAf > overall) return { af: p.popmaxAf, label: `集団最大頻度（${p.popmaxPop}）`, filtering: false }
  return { af: overall, label: '頻度', filtering: false }
}

/** faf95 が使えないときは、生の頻度で代用した旨を必ず注記に残す。 */
const RAW_AF_NOTE = 'GroupMax Filtering AF（faf95）を取得できないため生の頻度で判定しています。VCEP の閾値は faf95 で定義されるため要確認'

const THREE =/^p\.([A-Z][a-z]{2})(\d+)([A-Z][a-z]{2}|=|Ter|\*)/

/** VEP の hgvsp（"ENSP…:p.Arg248Gln"）からミスセンス変化を取り出す。 */
export function parseProteinChange(hgvsp?: string): { ref: string; pos: number; alt: string } | null {
  const m = THREE.exec(hgvsp?.split(':').pop() ?? '')
  if (!m || m[3] === '=' || m[3] === 'Ter' || m[3] === '*') return null
  return { ref: m[1], pos: Number(m[2]), alt: m[3] }
}

const has = (tc: VepTranscriptConsequence | null, terms: readonly string[]) => !!tc?.consequenceTerms.some((t) => terms.includes(t))
const isMissense = (tc: VepTranscriptConsequence | null) => has(tc, ['missense_variant'])

const failedReason = (r: SourceResult<unknown>) => (r.status === 'failed' ? `${r.source} 取得失敗: ${r.error}` : '')

function base(id: string): CodeEvaluation {
  const def = SMALL_CODES.find((c) => c.id === id)!
  return { id, state: 'not_met', strength: def.defaultStrength, reason: '', notes: [], vcepNotApplicable: false, sources: [] }
}

/**
 * in silico スコアを統合する。Ensembl VEP のプラグインを一次とし、
 * 欠けている分だけ MyVariant.info の REVEL と Broad の SpliceAI で補う。
 */
export function mergeInSilico(ev: SmallEvidence): InSilicoScores {
  const out: InSilicoScores = { ...(ev.transcript?.inSilico ?? {}) }
  if (out.revel === undefined && ev.revel.status === 'ok' && ev.revel.data !== undefined) out.revel = ev.revel.data
  if (!out.spliceAi && ev.splice.status === 'ok') out.spliceAi = { maxDelta: ev.splice.data.maxDelta, provider: 'broad' }
  return out
}

/** 補完ソースのうち、取得に失敗したもの（スコア不在と取得失敗を区別するため）。 */
const fetchFailures = (ev: SmallEvidence) => ({
  missense: ev.revel.status === 'failed',
  splice: ev.splice.status === 'failed',
})

// ---------- 個別コードの自動判定 ----------

function evalFreq(id: 'BA1' | 'BS1', ev: SmallEvidence, threshold: number): CodeEvaluation {
  const e = base(id)
  e.sources = [ev.population.source]
  if (ev.population.status === 'failed') return { ...e, state: 'not_evaluable', reason: failedReason(ev.population) }
  const p = ev.population.data
  e.notes = freqNote(p)
  if (!p.present || p.af === undefined) return { ...e, state: 'not_met', reason: 'gnomAD に記載なし（頻度 0 扱い）' }
  const f = maxFreq(p)
  const met = f.af >= threshold
  return {
    ...e, state: met ? 'met' : 'not_met',
    reason: `${f.label} ${fmtAf(f.af)}（${pct(f.af)}）${met ? '≥' : '<'} 閾値 ${threshold}`,
    notes: f.filtering ? e.notes : [...e.notes, RAW_AF_NOTE],
  }
}

function evalBS2(ev: SmallEvidence): CodeEvaluation {
  const e = base('BS2')
  e.sources = [ev.population.source]
  if (ev.population.status === 'failed') return { ...e, state: 'not_evaluable', reason: failedReason(ev.population) }
  const p = ev.population.data
  e.notes = freqNote(p)
  if (!p.present) return { ...e, state: 'not_met', reason: 'gnomAD に記載なし' }
  if (p.hom === undefined) return { ...e, state: 'no_evidence', reason: 'ホモ接合数の情報なし' }
  const met = p.hom >= THRESHOLDS.bs2Hom
  return { ...e, state: met ? 'met' : 'not_met', reason: `ホモ接合 ${p.hom} 人 ${met ? '≥' : '<'} 閾値 ${THRESHOLDS.bs2Hom}` }
}

function evalPM2(ev: SmallEvidence): CodeEvaluation {
  const e = base('PM2')
  e.sources = [ev.population.source]
  if (ev.population.status === 'failed') return { ...e, state: 'not_evaluable', reason: failedReason(ev.population) }
  const p = ev.population.data
  e.notes = freqNote(p)
  if (!p.present || p.af === undefined) {
    return { ...e, state: 'met', reason: 'gnomAD に不在', notes: [...e.notes, '不在は当該部位のカバレッジが十分である前提。深度は未確認'] }
  }
  const f = maxFreq(p)
  const met = f.af <= THRESHOLDS.pm2Af
  return {
    ...e, state: met ? 'met' : 'not_met',
    reason: `${f.label} ${fmtAf(f.af)} ${met ? '≤' : '>'} 閾値 ${THRESHOLDS.pm2Af}`,
    notes: f.filtering ? e.notes : [...e.notes, RAW_AF_NOTE],
  }
}

/**
 * PP3 / BP4。ミスセンス予測とスプライス予測を独立に評価し（insilico.ts）、
 * - PP3: いずれかの線が病的なら、最も強い強度で適用する
 * - BP4: 病的側の線が 1 本も無く、かつ「主たる論点の線」が良性のときだけ適用する
 * 取得できなかった線があるときは、評価不可／要確認として人の判断に委ねる。
 */
function evalInSilico(id: 'PP3' | 'BP4', ev: SmallEvidence, pp3Met: boolean): CodeEvaluation {
  const e = base(id)
  const lines = inSilicoLines(ev.transcript, mergeInSilico(ev), fetchFailures(ev))
  if (lines.length === 0)
    return { ...e, state: 'not_applicable', reason: has(ev.transcript, LOF_CONSEQUENCES) ? 'タンパク切断型のため in silico 予測は根拠にしない（PVS1 で評価する）' : 'in silico 予測の対象となるバリアント型ではない' }

  e.sources = [...new Set(lines.flatMap((l) => l.sources))]
  e.notes = [...new Set(lines.flatMap((l) => l.notes))]
  const detail = (l: (typeof lines)[number]) => `${l.label}: ${l.reason}`
  const unevaluable = lines.filter((l) => l.status === 'unevaluable')
  const pathogenic = lines.filter((l) => l.status === 'pathogenic')
  const needsReview = lines.some((l) => l.needsReview)

  // 「スコアが無い」のか「取得に失敗した」のかは、主たる論点の線で判断する
  const primary = lines.filter((l) => l.primary)
  const deciding = primary.length ? primary : lines
  const noScoreOnly = deciding.filter((l) => l.status === 'unevaluable').every((l) => l.noScore)

  if (id === 'PP3') {
    if (pathogenic.length > 0) {
      const strength = capStrength(pathogenic.reduce<Strength | undefined>((a, l) => strongerOf(a, l.strength), undefined)!, PP3_MAX_STRENGTH)
      return { ...e, state: 'met', strength, reason: pathogenic.map(detail).join(' / '), notes: [...e.notes, ...(needsReview ? ['予測器の扱いに要確認の事情があります。根拠を確認のうえ採用してください'] : [])] }
    }
    if (unevaluable.length === lines.length)
      return { ...e, state: noScoreOnly ? 'no_evidence' : 'not_evaluable', reason: unevaluable.map(detail).join(' / ') }
    return { ...e, state: 'not_met', reason: lines.map(detail).join(' / '), notes: [...e.notes, ...(unevaluable.length ? ['一部の予測を取得できていません（エビデンスなしとは異なります）'] : [])] }
  }

  // BP4
  if (pp3Met) return { ...e, state: 'not_applicable', reason: 'PP3 が成立するため BP4 は適用しない' }
  if (pathogenic.length > 0) return { ...e, state: 'not_met', reason: `病的側の予測があるため適用しない（${pathogenic.map(detail).join(' / ')}）` }
  const eligible = primary
  if (eligible.length === 0)
    return { ...e, state: 'not_applicable', reason: 'このバリアントにとって主たる論点の予測が良性側の根拠にならない（ミスセンスのスプライス予測のみ等）' }
  const benign = eligible.filter((l) => l.status === 'benign')
  if (benign.length > 0) {
    // 良性側は較正表（Pejaver 2022）が上限を定めているため、ここでは頭打ちにしない
    const strength = benign.reduce<Strength | undefined>((a, l) => strongerOf(a, l.strength), undefined)!
    return { ...e, state: 'met', strength, reason: benign.map(detail).join(' / '), notes: [...e.notes, ...(unevaluable.length ? ['取得できていない予測があります。根拠を確認のうえ採用してください'] : [])] }
  }
  if (eligible.every((l) => l.status === 'unevaluable'))
    return { ...e, state: noScoreOnly ? 'no_evidence' : 'not_evaluable', reason: eligible.map(detail).join(' / ') }
  return { ...e, state: 'not_met', reason: eligible.map(detail).join(' / ') }
}

/**
 * BP7。同義置換・イントロンのうち、スプライスに影響せず、かつ保存されていないもの。
 * 保存性は phyloP100way → GERP++ → Ensembl EPO の順でフォールバックする
 * （dbNSFP が収録しない深部イントロンでも評価できるようにするため）。
 */
function evalBP7(ev: SmallEvidence): CodeEvaluation {
  const e = base('BP7')
  const tc = ev.transcript
  if (!has(tc, BP7_CONSEQUENCES)) return { ...e, state: 'not_applicable', reason: '同義置換・イントロンのバリアントではない' }
  if (has(tc, SPLICE_REGION_CONSEQUENCES)) return { ...e, state: 'not_applicable', reason: 'スプライス領域内のため BP7 の対象外' }

  const scores = mergeInSilico(ev)
  const splice = inSilicoLines(tc, scores, fetchFailures(ev)).find((l) => l.label === 'スプライス予測')
  e.sources = splice?.sources ?? ['Ensembl VEP プラグイン']
  e.notes = splice?.notes ?? []
  if (!splice || splice.status === 'unevaluable')
    return { ...e, state: 'not_evaluable', reason: `スプライスへの影響を確認できないため評価不可（${splice?.reason ?? 'スプライス予測なし'}）` }
  if (splice.status !== 'benign') return { ...e, state: 'not_met', reason: `スプライスへの影響がないとは言えない（${splice.reason}）` }

  const s = scores
  const cons =
    s.phyloP100way !== undefined ? { value: s.phyloP100way, max: BP7_CONSERVATION.phyloPMax, label: 'phyloP100way' }
    : s.gerp !== undefined ? { value: s.gerp, max: BP7_CONSERVATION.gerpMax, label: 'GERP++' }
    : s.ensemblConservation !== undefined ? { value: s.ensemblConservation, max: BP7_CONSERVATION.ensemblMax, label: 'Ensembl 保存性 (EPO)' }
    : undefined
  if (!cons) return { ...e, state: 'not_evaluable', reason: `保存性スコア（phyloP / GERP++ / Ensembl EPO）を取得できないため評価不可（${splice.reason}）` }
  if (cons.value > cons.max)
    return { ...e, state: 'not_met', reason: `${splice.reason} だが ${cons.label} ${cons.value.toFixed(2)} > ${cons.max} で保存されている` }
  return { ...e, state: 'met', reason: `${splice.reason}、${cons.label} ${cons.value.toFixed(2)} ≤ ${cons.max}（保存されていない）` }
}

function evalPM4(ev: SmallEvidence): CodeEvaluation {
  const e = base('PM4')
  const tc = ev.transcript
  if (has(tc, ['frameshift_variant']) || !has(tc, INFRAME_CONSEQUENCES)) return { ...e, state: 'not_applicable', reason: 'インフレーム長変化/終止コドン消失ではない' }
  return { ...e, state: 'met', reason: `${tc!.consequenceTerms.filter((t) => INFRAME_CONSEQUENCES.includes(t)).join(', ')}`, notes: ['反復領域かどうかは未判定。反復領域なら不採用'], sources: ['Ensembl VEP'] }
}

function evalPM1(ev: SmallEvidence): CodeEvaluation {
  const e = base('PM1')
  e.sources = ['Ensembl VEP (domains)']
  if (!isMissense(ev.transcript)) return { ...e, state: 'not_applicable', reason: 'ミスセンス以外には適用しない' }
  const doms = (ev.transcript?.domains ?? []).filter((d) => PM1_DOMAIN_DBS.includes(d.db))
  if (!doms.length) return { ...e, state: 'not_met', reason: '注釈された機能ドメイン内ではない' }
  const reason = `ドメイン内: ${doms.map((d) => `${d.db}:${d.name}`).join(', ')}`
  // VCEP がある遺伝子の PM1 は、仕様が定める特定の残基/領域でのみ成立する。Pfam 等のドメイン内というだけでは自動採用しない
  if (specsForGene(ev).length) {
    return { ...e, state: 'candidate', reason, notes: ['VCEP 仕様がある遺伝子のため、PM1 は仕様の定める領域に該当するか確認のうえ採用してください（自動では採点しません）'] }
  }
  return { ...e, state: 'met', reason, notes: ['ホットスポット定義は未検証（ドメイン内のみで判定）'] }
}

function evalCodon(id: 'PS1' | 'PM5', ev: SmallEvidence, ps1Met: boolean): CodeEvaluation {
  const e = base(id)
  e.sources = ['ClinVar (MyVariant.info)']
  const pc = parseProteinChange(ev.transcript?.hgvsp)
  if (!isMissense(ev.transcript) || !pc) return { ...e, state: 'not_applicable', reason: 'ミスセンス以外には適用しない' }
  if (ev.clinvarCodon.status === 'failed') return { ...e, state: 'not_evaluable', reason: failedReason(ev.clinvarCodon) }
  // PS1/PM5 の根拠は「同一残基の既知のミスセンス」。終止コドン獲得(Ter)は機能喪失の根拠であり対象外
  const others = ev.clinvarCodon.data.filter((v) => v.id !== ev.selfId && v.plp && v.alt !== 'Ter')
  const same = others.filter((v) => v.alt === pc.alt)
  const diff = others.filter((v) => v.alt !== pc.alt)
  const cite = (vs: ClinvarCodonVariant[]) => vs.slice(0, 3).map((v) => `VCV${v.clinvarId ?? '?'}(p.${pc.ref}${pc.pos}${v.alt})`).join(', ')
  if (id === 'PS1') {
    return same.length
      ? { ...e, state: 'met', reason: `同一置換が ClinVar で P/LP: ${cite(same)}`, notes: ['別の塩基変化による同一アミノ酸置換であることを確認'] }
      : { ...e, state: others.length || ev.clinvarCodon.data.length ? 'not_met' : 'no_evidence', reason: '同一アミノ酸置換の P/LP なし' }
  }
  if (ps1Met) return { ...e, state: 'not_applicable', reason: 'PS1 が成立するため PM5 は適用しない' }
  return diff.length
    ? { ...e, state: 'met', reason: `同一残基の別置換が ClinVar で P/LP: ${cite(diff)}` }
    : { ...e, state: ev.clinvarCodon.data.length ? 'not_met' : 'no_evidence', reason: '同一残基の別置換の P/LP なし' }
}

function evalPVS1(ev: SmallEvidence): CodeEvaluation {
  const e = base('PVS1')
  const tc = ev.transcript
  if (!has(tc, LOF_CONSEQUENCES)) return { ...e, state: 'not_applicable', reason: 'LoF 型の consequence ではない' }
  const terms = tc!.consequenceTerms.filter((t) => LOF_CONSEQUENCES.includes(t))
  const notes: string[] = ['要確認: LoF が疾患機序か / NMD を受けるか / 代替転写産物・救済の有無']
  if (ev.dosage.status === 'failed') notes.push(`LoF 機序の根拠(Dosage)は ${failedReason(ev.dosage)}`)
  else if (ev.dosage.data === null) notes.push('ClinGen Dosage に当該遺伝子の評価なし。LoF 機序を別途確認')
  else if (ev.dosage.data.hi === 3) notes.push('ClinGen Dosage: HI=3（ハプロ不全が十分に確立）')
  else notes.push(`ClinGen Dosage: HI=${ev.dosage.data.hi ?? '未評価'}（ハプロ不全の確立が不十分/未評価）`)
  const exon = tc!.exon
  const last = exon && /^(\d+)\/\1$/.test(exon)
  if (last && has(tc, ['stop_gained', 'frameshift_variant'])) notes.push(`最終エクソン(${exon}): NMD を回避する可能性 → Strong 以下を検討`)
  if (has(tc, ['start_lost'])) notes.push('開始コドン消失: 下流の代替開始点の有無を確認（PVS1 の強度は低くなりうる）')
  if (has(tc, ['splice_donor_variant', 'splice_acceptor_variant'])) notes.push('スプライス部位: エクソンスキップ/フレーム維持かを確認')
  return { ...e, state: 'candidate', reason: `LoF 候補 – 要確認（${terms.join(', ')}）`, notes, sources: ['Ensembl VEP', 'ClinGen Dosage'] }
}

// ---------- CSpec(VCEP) の上書き ----------

/** 評価対象の遺伝子を対象に含む CSpec（VCEP 仕様）だけを返す。対象外の遺伝子に他の VCEP の仕様は適用しない。 */
export function specsForGene(ev: Pick<SmallEvidence, 'gene' | 'cspec'>): Array<{ doc: CSpecDoc; ruleSet: CSpecDoc['ruleSets'][number] }> {
  const gene = ev.gene?.toUpperCase()
  if (!gene) return []
  return ev.cspec.flatMap((doc) => {
    const ruleSet = doc.ruleSets.find((r) => r.genes.some((g) => g.toUpperCase() === gene))
    return ruleSet ? [{ doc, ruleSet }] : []
  })
}

/** 遺伝子に対応する CSpec の特定の code を取り出す。複数 VCEP がある場合は先頭を使う。 */
function specCode(ev: SmallEvidence, id: string): { doc: CSpecDoc; code: CSpecCode } | null {
  for (const { doc, ruleSet } of specsForGene(ev)) {
    const code = ruleSet.codes[id]
    if (code) return { doc, code }
  }
  return null
}

const FREQ_CODES = new Set(['BA1', 'BS1', 'BS2', 'PM2'])

function applySpec(e: CodeEvaluation, ev: SmallEvidence): CodeEvaluation {
  const hit = specCode(ev, e.id)
  if (!hit) return e
  const { doc, code } = hit
  const common = { specId: doc.id, specLabel: `${doc.affiliation} ${doc.label} v${doc.version}` }
  if (code.strengths.length === 0) {
    return {
      ...e, vcepNotApplicable: true,
      override: { ...common, kind: 'not_applicable', message: `${common.specLabel} では ${e.id} は適用不可` },
    }
  }
  const allowed = code.strengths.map((s) => CSPEC_STRENGTH[s.label.toLowerCase()]).filter((s): s is Strength => !!s)
  let out = e
  if (allowed.length && !allowed.includes(e.strength)) {
    // 許容強度のうち元の強度に最も近いもの（同距離なら弱い側）へ寄せる
    const dist = (s: Strength) => Math.abs(STRENGTH_POINTS[s] - STRENGTH_POINTS[e.strength])
    const to = allowed.reduce((a, b) => (dist(b) < dist(a) || (dist(b) === dist(a) && STRENGTH_POINTS[b] < STRENGTH_POINTS[a]) ? b : a))
    out = {
      ...out, strength: to,
      override: {
        ...common, kind: allowed.length === 1 ? 'strength' : 'ambiguous', from: e.strength, to,
        message: `${common.specLabel}: ${e.id} は ${allowed.map((s) => STRENGTH_LABEL[s]).join('/')} のみ → ${STRENGTH_LABEL[to]} を使用${allowed.length > 1 ? '（複数候補のため要確認）' : ''}`,
      },
    }
  }
  if (FREQ_CODES.has(e.id) && code.thresholdHints.length) {
    out = {
      ...out,
      notes: [...out.notes, `VCEP 仕様に頻度閾値の記載あり（手掛かり: ${code.thresholdHints.join(', ')}）。自動判定は既定閾値を使用 → ${common.specLabel} を確認`],
      override: out.override ?? { ...common, kind: 'threshold_unverified', message: `${e.id}: VCEP の頻度閾値が既定値と異なる可能性（自動では置換していません）` },
    }
  }
  return out
}

// ---------- 全体 ----------

export function autoEvaluate(ev: SmallEvidence): CodeEvaluation[] {
  const ba1 = evalFreq('BA1', ev, THRESHOLDS.ba1Af)
  const bs1 = evalFreq('BS1', ev, THRESHOLDS.bs1Af)
  if (ba1.state === 'met' && bs1.state === 'met') {
    bs1.state = 'not_applicable'
    bs1.reason += '（BA1 が成立するため重複して計上しない）'
  }
  const ps1 = evalCodon('PS1', ev, false)
  const pp3 = evalInSilico('PP3', ev, false)
  const byId: Record<string, CodeEvaluation> = {
    PVS1: evalPVS1(ev), PS1: ps1, PM5: evalCodon('PM5', ev, ps1.state === 'met'), PM1: evalPM1(ev), PM2: evalPM2(ev), PM4: evalPM4(ev),
    PP3: pp3, BA1: ba1, BS1: bs1, BS2: evalBS2(ev), BP4: evalInSilico('BP4', ev, pp3.state === 'met'), BP7: evalBP7(ev),
  }
  return SMALL_CODES.map((def) => {
    const e = byId[def.id] ?? { ...base(def.id), state: 'manual' as const, reason: '人が入力' }
    return applySpec(e, ev)
  })
}

/** 自動判定 + 手動入力 → 点数と分類。手動入力が変わるたびにこれだけを再計算する。 */
/**
 * 人が採否を入力できるか。自動で成立したもの以外はすべて手動で採用できる
 * （非該当・適用外・エビデンスなし・評価不可・VCEP で適用不可を含む）。
 * 自動判定はあくまで参考であり、最終判断は担当者が行うため。
 */
export const acceptsManual = (e: CodeEvaluation) => e.vcepNotApplicable || e.state !== 'met'

/** 自動判定では成立しなかった状態。手動で採用したら「上書き」として警告に残す。 */
const AUTO_NEGATIVE: EvalState[] = ['not_met', 'not_applicable', 'no_evidence', 'not_evaluable']

export function scoreSmall(evaluations: CodeEvaluation[], manual: ManualMap = {}): SmallResult {
  const scored: ScoredCode[] = evaluations.map((e) => {
    const def = SMALL_CODES.find((c) => c.id === e.id)!
    const m = manual[e.id]
    let counted = false
    let strength = e.strength
    if (!acceptsManual(e)) counted = true
    else {
      counted = !!m?.met
      if (m?.strength) strength = m.strength
    }
    const sign = def.direction === 'pathogenic' ? 1 : -1
    return { id: e.id, counted, strength, points: counted ? sign * STRENGTH_POINTS[strength] : 0 }
  })
  const pathogenicPoints = scored.filter((s) => s.points > 0).reduce((a, s) => a + s.points, 0)
  const benignPoints = scored.filter((s) => s.points < 0).reduce((a, s) => a + s.points, 0)
  const total = pathogenicPoints + benignPoints
  const standaloneApplied = scored.some((s) => s.id === STANDALONE_CODE && s.counted)
  const warnings: string[] = []
  if (pathogenicPoints > 0 && benignPoints < 0) warnings.push('病的・良性の両方のエビデンスがあります（矛盾）。点数は合算していますが、専門家の判断が必要です')
  if (standaloneApplied && pathogenicPoints > 0) warnings.push('BA1（Stand-alone）が成立していますが病的エビデンスもあります。頻度データまたは病的コードの適用を再確認してください')
  const notEvaluable = evaluations.filter((e) => e.state === 'not_evaluable' && !e.vcepNotApplicable).map((e) => e.id)
  if (notEvaluable.length) warnings.push(`評価不可のコード（${notEvaluable.join(', ')}）があるため、この分類は暫定です`)
  const adopted = (e: CodeEvaluation) => acceptsManual(e) && !!manual[e.id]?.met
  const overrides: SmallResult['overrides'] = {
    auto: evaluations.filter((e) => adopted(e) && !e.vcepNotApplicable && AUTO_NEGATIVE.includes(e.state)).map((e) => e.id),
    vcep: evaluations.filter((e) => adopted(e) && e.vcepNotApplicable).map((e) => e.id),
    warnings: [],
  }
  if (overrides.auto.length) overrides.warnings.push(`自動判定で成立しなかったコード（${overrides.auto.join(', ')}）を手動で採用しています。採用の根拠を記録してください`)
  if (overrides.vcep.length) overrides.warnings.push(`VCEP 仕様で適用不可とされているコード（${overrides.vcep.join(', ')}）を手動で採用しています。VCEP 仕様との整合を確認してください`)
  warnings.push(...overrides.warnings)
  return {
    evaluations, scored, pathogenicPoints, benignPoints, total,
    classification: standaloneApplied ? 'Benign' : classifyPoints(total),
    standaloneApplied, warnings, notEvaluable, overrides,
  }
}

export function evaluateSmall(ev: SmallEvidence, manual: ManualMap = {}): SmallResult {
  return scoreSmall(autoEvaluate(ev), manual)
}
