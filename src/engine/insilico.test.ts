import { describe, expect, it } from 'vitest'
import type { InSilicoScores, VepTranscriptConsequence } from '../api/vep.ts'
import { dbnsfpForTranscript, inSilicoFrom, spliceScoresFrom } from '../api/vep.ts'
import { inSilicoLines, missenseComponent, spliceComponent } from './insilico.ts'

const tc = (terms: string[], inSilico: InSilicoScores = {}): VepTranscriptConsequence => ({
  transcriptId: 'ENST1', geneSymbol: 'GENE', consequenceTerms: terms, canonical: true, domains: [], inSilico,
})
const splice = (maxDelta: number): InSilicoScores => ({ spliceAi: { maxDelta, provider: 'ensembl-vep' } })

describe('dbNSFP の転写産物への対応づけ', () => {
  it('Ensembl_transcriptid の並びで値を選ぶ', () => {
    expect(dbnsfpForTranscript('0.1,0.9,0.5', 'ENST1,ENST2,ENST3', 'ENST2')).toEqual({ value: 0.9 })
    // バージョン付きでも対応づく
    expect(dbnsfpForTranscript('0.1,0.9', 'ENST1.3,ENST2.1', 'ENST2.9')).toEqual({ value: 0.9 })
  })
  it('対応づけできず値が割れていれば最大値 + ambiguous', () => {
    expect(dbnsfpForTranscript('0.1,0.9', 'ENST7,ENST8', 'ENST2')).toEqual({ value: 0.9, ambiguous: true })
    expect(dbnsfpForTranscript('0.9,0.9', undefined, 'ENST2')).toEqual({ value: 0.9 })
  })
  it('欠測（.）と invalid_field と未指定はスコアなし', () => {
    expect(dbnsfpForTranscript('.,.', 'ENST1,ENST2', 'ENST1')).toEqual({})
    expect(dbnsfpForTranscript('invalid_field', undefined, 'ENST1')).toEqual({})
    expect(dbnsfpForTranscript(undefined, undefined, 'ENST1')).toEqual({})
  })
  it('数値そのままも受ける', () => {
    expect(dbnsfpForTranscript(0.42, undefined, 'ENST1')).toEqual({ value: 0.42 })
  })
})

describe('SpliceAI の正規化', () => {
  it('欠けた成分は 0 として最大値を出す', () => {
    expect(spliceScoresFrom({ DS_AG: 0.1, DS_DL: 0.8 })).toMatchObject({ maxDelta: 0.8, dsAL: 0, provider: 'ensembl-vep' })
  })
  it('4 つとも無ければスコアなし', () => {
    expect(spliceScoresFrom({ SYMBOL: 'TP53' })).toBeUndefined()
    expect(spliceScoresFrom(undefined)).toBeUndefined()
  })
})

describe('inSilicoFrom', () => {
  it('プラグインの応答をまとめて取り出す', () => {
    const s = inSilicoFrom({
      transcript_id: 'ENST2', consequence_terms: ['missense_variant'],
      revel_score: '0.1,0.9', ensembl_transcriptid: 'ENST1,ENST2',
      cadd_phred: 28.4, conservation: 0.26, alphamissense: { am_pathogenicity: 0.99, am_class: 'likely_pathogenic' },
      spliceai: { DS_DL: 0.94 }, maxentscan_ref: 9.49, maxentscan_alt: 1.31, ada_score: 0.99, rf_score: 0.93,
      'gerp++_rs': 3.65, phylop100way_vertebrate: '6.1,6.1',
    })
    expect(s).toMatchObject({
      revel: 0.9, cadd: 28.4, ensemblConservation: 0.26, alphaMissense: 0.99, alphaMissenseClass: 'likely_pathogenic',
      gerp: 3.65, phyloP100way: 6.1, adaScore: 0.99, rfScore: 0.93,
    })
    expect(s.spliceAi?.maxDelta).toBe(0.94)
    // maxentscan_diff が無ければ ref - alt で補う
    expect(s.maxEntScan).toEqual({ ref: 9.49, alt: 1.31, diff: 9.49 - 1.31 })
  })
})

describe('ミスセンス予測の線', () => {
  it('REVEL を一次に使う（Pejaver 2022）', () => {
    expect(missenseComponent({ revel: 0.934 })).toMatchObject({ status: 'pathogenic', strength: 'strong' })
    expect(missenseComponent({ revel: 0.002 })).toMatchObject({ status: 'benign', strength: 'very_strong' })
    expect(missenseComponent({ revel: 0.4 })).toMatchObject({ status: 'neutral' })
  })
  it('REVEL が無いときだけ AlphaMissense を Supporting 上限で代用する', () => {
    expect(missenseComponent({ alphaMissense: 0.9 })).toMatchObject({ status: 'pathogenic', strength: 'supporting', needsReview: true })
    expect(missenseComponent({ alphaMissense: 0.1 })).toMatchObject({ status: 'benign', strength: 'supporting', needsReview: true })
    // REVEL があれば AlphaMissense は採点に使わない（参考値として注記に残す）
    const e = missenseComponent({ revel: 0.4, alphaMissense: 0.9 })
    expect(e.status).toBe('neutral')
    expect(e.notes.join()).toContain('AlphaMissense 0.900')
  })
  it('予測器の向きが食い違えば要確認を立てる（採点は REVEL のまま）', () => {
    const e = missenseComponent({ revel: 0.95, alphaMissense: 0.1 })
    expect(e).toMatchObject({ status: 'pathogenic', strength: 'strong', needsReview: true })
    expect(e.reason).toContain('一致しません')
  })
  it('スコア不在と取得失敗を区別する', () => {
    expect(missenseComponent({})).toMatchObject({ status: 'unevaluable', noScore: true })
    expect(missenseComponent({}, true)).toMatchObject({ status: 'unevaluable', noScore: false })
  })
})

describe('スプライス予測の線', () => {
  it('SpliceAI の閾値で強度を決める', () => {
    expect(spliceComponent(splice(0.95))).toMatchObject({ status: 'pathogenic', strength: 'strong' })
    expect(spliceComponent(splice(0.6))).toMatchObject({ status: 'pathogenic', strength: 'moderate' })
    expect(spliceComponent(splice(0.3))).toMatchObject({ status: 'pathogenic', strength: 'supporting' })
    expect(spliceComponent(splice(0.15))).toMatchObject({ status: 'neutral' })
    expect(spliceComponent(splice(0.05))).toMatchObject({ status: 'benign', strength: 'supporting' })
  })
  it('SpliceAI が無ければ代替予測を Supporting 上限で使う（病的側のみ）', () => {
    expect(spliceComponent({ maxEntScan: { ref: 9.5, alt: 1.3, diff: 8.2 } })).toMatchObject({ status: 'pathogenic', strength: 'supporting', needsReview: true })
    // 元の部位が弱ければ MaxEntScan の低下は根拠にしない
    expect(spliceComponent({ maxEntScan: { ref: 1.0, alt: -5, diff: 6 } })).toMatchObject({ status: 'unevaluable' })
    expect(spliceComponent({ adaScore: 0.99 })).toMatchObject({ status: 'pathogenic', strength: 'supporting' })
    // 低い代替スコアは良性の根拠にしない
    expect(spliceComponent({ adaScore: 0.01, rfScore: 0.02 })).toMatchObject({ status: 'unevaluable' })
  })
})

describe('バリアント型ごとの証拠線の組み立て', () => {
  it('ミスセンスではミスセンス予測が主、スプライス予測は参考', () => {
    const lines = inSilicoLines(tc(['missense_variant'], { revel: 0.9, ...splice(0.0) }), { revel: 0.9, ...splice(0.0) })
    expect(lines.map((l) => [l.label, l.primary])).toEqual([['ミスセンス予測', true], ['スプライス予測', false]])
  })
  it('同義置換・イントロンではスプライス予測が主', () => {
    for (const t of ['synonymous_variant', 'intron_variant', '5_prime_UTR_variant']) {
      const lines = inSilicoLines(tc([t], splice(0.3)), splice(0.3))
      expect(lines.map((l) => [l.label, l.primary])).toEqual([['スプライス予測', true]])
    }
  })
  it('正準スプライス部位は PP3 には使うが BP4 の主たる線にはしない', () => {
    const lines = inSilicoLines(tc(['splice_donor_variant'], splice(0.9)), splice(0.9))
    expect(lines.map((l) => [l.label, l.primary, l.status])).toEqual([['スプライス予測', false, 'pathogenic']])
  })
  it('タンパク切断型には線を立てない', () => {
    for (const t of ['stop_gained', 'frameshift_variant', 'start_lost', 'transcript_ablation'])
      expect(inSilicoLines(tc([t], splice(0.0)), splice(0.0))).toEqual([])
  })
})
