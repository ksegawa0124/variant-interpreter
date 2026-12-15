import { describe, expect, it } from 'vitest'
import { accessionForChrom, normalizeRawInput, parseVariantInput, queryHgvsOf } from './parseInput.ts'

// 外部 API が HTTP 400 / 500 を返す入力表記を、照会前に吸収できているかを確認する。
describe('normalizeRawInput', () => {
  it('全角文字を半角へ直す（日本語 IME 由来）', () => {
    const r = normalizeRawInput('ＮＭ＿０００５４６．６：ｃ．７４３Ｇ＞Ａ')
    expect(r.text).toBe('NM_000546.6:c.743G>A')
    expect(r.notes.join()).toContain('全角文字')
  })
  it('末尾のアミノ酸変化の併記を外す（ClinVar の表示名）', () => {
    const r = normalizeRawInput('NM_000546.6(TP53):c.743G>A (p.Arg248Gln)')
    expect(r.text).toBe('NM_000546.6(TP53):c.743G>A')
    expect(r.notes.join()).toContain('アミノ酸変化')
  })
  it('前後の引用符・空白・ゼロ幅文字を外す', () => {
    expect(normalizeRawInput('  "NM_000546.6:c.743G>A"  ').text).toBe('NM_000546.6:c.743G>A')
    expect(normalizeRawInput('NM_000546.6:c.743G>A​').text).toBe('NM_000546.6:c.743G>A')
    expect(normalizeRawInput('NM_000546.6:c.743G>A ').text).toBe('NM_000546.6:c.743G>A')
  })
  it('アミノ酸変化だけの入力は消さない', () => {
    expect(normalizeRawInput('(p.Arg248Gln)').text).toBe('(p.Arg248Gln)')
  })
  it('正常な入力は書き換えない', () => {
    const r = normalizeRawInput('NM_000546.6:c.743G>A')
    expect(r.text).toBe('NM_000546.6:c.743G>A')
    expect(r.notes).toEqual([])
  })
})

describe('parseVariantInput: 表記ゆれ', () => {
  it('ClinVar の表示名から HGVS.c を取り出す', () => {
    const p = parseVariantInput('NM_000546.6(TP53):c.743G>A (p.Arg248Gln)')
    expect(p).toMatchObject({ kind: 'hgvs_c', transcript: 'NM_000546.6', gene: 'TP53', description: '743G>A' })
    expect(p.notes?.join()).toContain('アミノ酸変化')
  })
  it('全角の HGVS.c も判別できる', () => {
    expect(parseVariantInput('ＮＭ＿０００５４６．６：ｃ．７４３Ｇ＞Ａ')).toMatchObject({
      kind: 'hgvs_c',
      transcript: 'NM_000546.6',
      variantType: 'snv',
    })
  })
  it('染色体名の HGVS.g を受け付ける', () => {
    expect(parseVariantInput('chr17:g.7674220C>T')).toMatchObject({ kind: 'hgvs_g', chrom: '17', chromOnly: true })
    expect(parseVariantInput('17:g.7674220C>T')).toMatchObject({ kind: 'hgvs_g', chrom: '17' })
  })
  it('CNV 座標は従来どおり CNV として判別する', () => {
    expect(parseVariantInput('chr7:72663000-74133000 DEL')).toMatchObject({ kind: 'cnv', cnvType: 'DEL' })
  })
})

describe('照会用 HGVS の組み立て', () => {
  it('括弧内の遺伝子名を落とす（Allele Registry が解決できないため）', () => {
    expect(queryHgvsOf(parseVariantInput('NM_000546.6(TP53):c.743G>A (p.Arg248Gln)'), 'GRCh38')).toBe(
      'NM_000546.6:c.743G>A',
    )
  })
  it('染色体名を選択中のゲノムのアクセッションへ変換する', () => {
    expect(queryHgvsOf(parseVariantInput('chr17:g.7674220C>T'), 'GRCh38')).toBe('NC_000017.11:g.7674220C>T')
    expect(queryHgvsOf(parseVariantInput('chr17:g.7577538C>T'), 'GRCh37')).toBe('NC_000017.10:g.7577538C>T')
  })
  it('NC_ 指定はそのまま使う', () => {
    expect(queryHgvsOf(parseVariantInput('NC_000017.11:g.7674220C>T'), 'GRCh37')).toBe('NC_000017.11:g.7674220C>T')
  })
  it('参照配列のない HGVS.c は組み立てない', () => {
    expect(queryHgvsOf(parseVariantInput('c.743G>A'), 'GRCh38')).toBeUndefined()
  })
})

describe('accessionForChrom', () => {
  it('アセンブリごとのアクセッションを返す', () => {
    expect(accessionForChrom('17', 'GRCh38')).toBe('NC_000017.11')
    expect(accessionForChrom('chr17', 'GRCh37')).toBe('NC_000017.10')
    expect(accessionForChrom('X', 'GRCh38')).toBe('NC_000023.11')
    expect(accessionForChrom('Y', 'GRCh37')).toBe('NC_000024.9')
    expect(accessionForChrom('1', 'GRCh38')).toBe('NC_000001.11')
  })
  it('対応外の染色体では undefined', () => {
    expect(accessionForChrom('MT', 'GRCh38')).toBeUndefined()
    expect(accessionForChrom('23', 'GRCh38')).toBeUndefined()
  })
})
