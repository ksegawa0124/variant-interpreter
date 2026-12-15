// in silico 予測の集約。
//
// PP3 / BP4 / BP7 は「ミスセンス予測」と「スプライス予測」という性質の違う
// 2 本の証拠線を持つ。この 2 本をここで独立に評価し、コード側は結果を組み合わせるだけにする。
// 閾値は rules.ts の宣言からのみ読み、このファイルは数値を持たない。
//
// スコアは Ensembl VEP のプラグイン（SpliceAI / AlphaMissense / CADD / dbNSFP /
// MaxEntScan / dbscSNV）から取得する。MyVariant.info の REVEL は欠けている場合の補完に使う。
import type { InSilicoScores, VepTranscriptConsequence } from '../api/vep.ts'
import {
  ALPHAMISSENSE_CALIBRATION, REVEL_CALIBRATION, SPLICEAI_CALIBRATION, SPLICE_FALLBACK,
  SPLICE_PRIMARY_CONSEQUENCES, STRENGTH_LABEL, TRUNCATING_CONSEQUENCES, capStrength, type Strength,
} from './rules.ts'

/** 1 本の証拠線の評価結果。 */
export interface Component {
  /** pathogenic / benign は判定が付いた状態。neutral は閾値に届かなかった状態 */
  status: 'pathogenic' | 'benign' | 'neutral' | 'unevaluable'
  strength?: Strength
  reason: string
  /** 予測器どうしの不一致など、人の確認が要る事情 */
  needsReview?: boolean
  /** 取得はできたがスコアが存在しない（取得失敗とは区別する） */
  noScore?: boolean
  /** 画面に併記する参照値 */
  notes: string[]
  sources: string[]
}

const VEP_SRC = 'Ensembl VEP プラグイン'
const fmt = (x: number, d = 3) => x.toFixed(d)

/** ミスセンス予測の参考値（採点には使わない表示用）。 */
function missenseNotes(s: InSilicoScores): string[] {
  const n: string[] = []
  if (s.revel !== undefined) n.push(`REVEL ${fmt(s.revel)}${s.revelAmbiguous ? '（転写産物へ対応づけできず最大値）' : ''}`)
  if (s.alphaMissense !== undefined) n.push(`AlphaMissense ${fmt(s.alphaMissense)}${s.alphaMissenseClass ? `（${s.alphaMissenseClass}）` : ''}`)
  if (s.cadd !== undefined) n.push(`CADD PHRED ${fmt(s.cadd, 1)}`)
  if (s.bayesDel !== undefined) n.push(`BayesDel ${fmt(s.bayesDel)}`)
  if (s.phyloP100way !== undefined) n.push(`phyloP100way ${fmt(s.phyloP100way)}`)
  if (s.gerp !== undefined) n.push(`GERP++ ${fmt(s.gerp)}`)
  if (s.ensemblConservation !== undefined) n.push(`Ensembl 保存性 (EPO) ${fmt(s.ensemblConservation)}`)
  return n
}

/** スプライス予測の参考値。 */
function spliceNotes(s: InSilicoScores): string[] {
  const n: string[] = []
  if (s.spliceAi) {
    const a = s.spliceAi
    const parts = a.dsAG !== undefined
      ? `AG ${fmt(a.dsAG, 2)} / AL ${fmt(a.dsAL ?? 0, 2)} / DG ${fmt(a.dsDG ?? 0, 2)} / DL ${fmt(a.dsDL ?? 0, 2)}、`
      : ''
    n.push(`SpliceAI max Δ ${fmt(a.maxDelta)}（${parts}${a.provider === 'broad' ? 'Broad lookup' : VEP_SRC}）`)
  }
  if (s.maxEntScan) n.push(`MaxEntScan ref ${fmt(s.maxEntScan.ref, 2)} → alt ${fmt(s.maxEntScan.alt, 2)}（差 ${fmt(s.maxEntScan.diff, 2)}）`)
  if (s.adaScore !== undefined) n.push(`dbscSNV ada ${fmt(s.adaScore)}`)
  if (s.rfScore !== undefined) n.push(`dbscSNV rf ${fmt(s.rfScore)}`)
  return n
}

/**
 * ミスセンス予測の証拠線。
 * ClinGen SVI の推奨どおり、採点に使う較正済み予測器は 1 つ（REVEL）だけにする。
 * REVEL が無い場合に限り AlphaMissense を Supporting 上限で代用し、要確認を立てる。
 */
export function missenseComponent(s: InSilicoScores, fetchFailed = false): Component {
  const notes = missenseNotes(s)
  const sources = [VEP_SRC]

  // 予測器どうしの食い違いは採点に影響させず、要確認として出す
  let discord = ''
  if (s.revel !== undefined && s.alphaMissense !== undefined) {
    const revelPath = REVEL_CALIBRATION.pathogenic.some((t) => s.revel! >= t.min)
    const revelBen = REVEL_CALIBRATION.benign.some((t) => s.revel! <= t.max)
    const amPath = s.alphaMissense >= ALPHAMISSENSE_CALIBRATION.pathogenicMin
    const amBen = s.alphaMissense <= ALPHAMISSENSE_CALIBRATION.benignMax
    if ((revelPath && amBen) || (revelBen && amPath)) discord = '（REVEL と AlphaMissense の向きが一致しません）'
  }
  const flag = discord ? { needsReview: true } : {}

  if (s.revel !== undefined) {
    const v = s.revel
    const path = REVEL_CALIBRATION.pathogenic.find((t) => v >= t.min)
    if (path) return { status: 'pathogenic', strength: path.strength, reason: `REVEL ${fmt(v)} → 較正上 ${STRENGTH_LABEL[path.strength]}${discord}`, notes, sources, ...flag }
    const ben = REVEL_CALIBRATION.benign.find((t) => v <= t.max)
    if (ben) return { status: 'benign', strength: ben.strength, reason: `REVEL ${fmt(v)} → 較正上 ${STRENGTH_LABEL[ben.strength]}${discord}`, notes, sources, ...flag }
    return { status: 'neutral', reason: `REVEL ${fmt(v)} は病的側・良性側いずれの較正閾値にも届きません${discord}`, notes, sources, ...flag }
  }

  if (s.alphaMissense !== undefined) {
    const v = s.alphaMissense
    const cap = ALPHAMISSENSE_CALIBRATION.maxStrength
    if (v >= ALPHAMISSENSE_CALIBRATION.pathogenicMin)
      return { status: 'pathogenic', strength: cap, reason: `REVEL が無いため AlphaMissense ${fmt(v)} で代用（較正済み閾値ではないため ${STRENGTH_LABEL[cap]} 上限）`, notes, sources, needsReview: true }
    if (v <= ALPHAMISSENSE_CALIBRATION.benignMax)
      return { status: 'benign', strength: cap, reason: `REVEL が無いため AlphaMissense ${fmt(v)} で代用（較正済み閾値ではないため ${STRENGTH_LABEL[cap]} 上限）`, notes, sources, needsReview: true }
    return { status: 'neutral', reason: `AlphaMissense ${fmt(v)} はどちらの境界にも届きません`, notes, sources, needsReview: true }
  }

  return {
    status: 'unevaluable',
    noScore: !fetchFailed,
    reason: fetchFailed
      ? 'ミスセンス予測の取得に失敗したため評価できません（エビデンスなしとは異なります）'
      : 'このバリアントには REVEL / AlphaMissense のスコアがありません',
    notes, sources,
  }
}

/**
 * スプライス予測の証拠線。
 * SpliceAI を一次とし、事前計算値が無い場合に限り MaxEntScan / dbscSNV で代用する。
 * 代替予測は「影響あり」しか主張させない（低スコアを良性の根拠にしない）。
 */
export function spliceComponent(s: InSilicoScores, fetchFailed = false): Component {
  const notes = spliceNotes(s)
  const sources = [s.spliceAi?.provider === 'broad' ? 'SpliceAI lookup (Broad)' : VEP_SRC]

  if (s.spliceAi) {
    const d = s.spliceAi.maxDelta
    const path = SPLICEAI_CALIBRATION.pathogenic.find((t) => d >= t.min)
    if (path) return { status: 'pathogenic', strength: path.strength, reason: `SpliceAI max Δ ${fmt(d)} ≥ ${path.min} → ${STRENGTH_LABEL[path.strength]}`, notes, sources }
    if (d <= SPLICEAI_CALIBRATION.benignMax)
      return { status: 'benign', strength: 'supporting', reason: `SpliceAI max Δ ${fmt(d)} ≤ ${SPLICEAI_CALIBRATION.benignMax}（スプライスへの影響なし）`, notes, sources }
    return { status: 'neutral', reason: `SpliceAI max Δ ${fmt(d)} は病的側・良性側いずれの閾値にも届きません`, notes, sources }
  }

  const alt: string[] = []
  let strength: Strength | undefined
  if (s.maxEntScan && s.maxEntScan.ref >= SPLICE_FALLBACK.maxEntScanMinRef && s.maxEntScan.diff > 0) {
    const t = SPLICE_FALLBACK.maxEntScanDrop.find((x) => s.maxEntScan!.diff >= x.min)
    if (t) {
      strength = t.strength
      alt.push(`MaxEntScan の低下量 ${fmt(s.maxEntScan.diff, 2)}`)
    }
  }
  const dbsc = Math.max(s.adaScore ?? -Infinity, s.rfScore ?? -Infinity)
  if (Number.isFinite(dbsc) && dbsc >= SPLICE_FALLBACK.dbscSnvMin) {
    strength = strength ?? 'supporting'
    alt.push(`dbscSNV ${fmt(dbsc)}`)
  }
  if (strength)
    return {
      status: 'pathogenic',
      strength: capStrength(strength, SPLICE_FALLBACK.maxStrength),
      reason: `SpliceAI の事前計算値が無いため代替予測で判断: ${alt.join(' / ')}`,
      notes, sources, needsReview: true,
    }

  return {
    status: 'unevaluable',
    noScore: !fetchFailed,
    reason: 'SpliceAI の事前計算値が無く、代替予測（MaxEntScan / dbscSNV）でも判断できないため、スプライスへの影響を評価できません（エビデンスなしとは異なります）',
    notes, sources,
  }
}

export interface InSilicoLine extends Component {
  label: string
  /**
   * このバリアントにとって主たる論点の線か。
   * BP4 は主たる線が良性のときだけ適用し、PP3 の「エビデンスなし／評価不可」の
   * 区別も主たる線の状態で決める。
   */
  primary: boolean
}

const hasTerm = (tc: VepTranscriptConsequence | null, terms: readonly string[]) =>
  !!tc?.consequenceTerms.some((t) => terms.includes(t))

/**
 * バリアントの consequence に応じて、評価すべき証拠線を組み立てる。
 * - タンパク切断型には in silico の線を立てない（PVS1 の領域）
 *   ただしスプライス部位は SpliceAI が本来の根拠なので対象にする
 * - スプライス線を BP4 の根拠にできるのは、スプライスが主たる論点のときだけ
 */
export function inSilicoLines(
  tc: VepTranscriptConsequence | null,
  s: InSilicoScores,
  /** どの補完ソースの取得に失敗したか（スコア不在と取得失敗を区別するため） */
  failed: { missense?: boolean; splice?: boolean } = {},
): InSilicoLine[] {
  const missense = hasTerm(tc, ['missense_variant'])
  const spliceSite = hasTerm(tc, ['splice_acceptor_variant', 'splice_donor_variant'])
  const truncating = hasTerm(tc, TRUNCATING_CONSEQUENCES)
  const splicePrimary = hasTerm(tc, SPLICE_PRIMARY_CONSEQUENCES)

  if (truncating && !spliceSite) return []

  const lines: InSilicoLine[] = []
  if (missense) lines.push({ label: 'ミスセンス予測', primary: true, ...missenseComponent(s, failed.missense) })
  if (splicePrimary || spliceSite || missense)
    lines.push({
      label: 'スプライス予測',
      // 正準スプライス部位は PVS1 の領域。予測が低いことだけで BP4 を自動では付けない
      primary: splicePrimary && !missense && !spliceSite,
      ...spliceComponent(s, failed.splice),
    })
  return lines
}
