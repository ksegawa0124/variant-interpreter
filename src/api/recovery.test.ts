import { describe, expect, it, vi } from 'vitest'
import { HttpError, fetchJson, isPermanentApiError } from './http.ts'
import { explainRegistryError, fetchAlleleByHgvs, registryErrorOf, stripLegacyBases } from './alleleRegistry.ts'
import { genomicHgvsFromCoords, parseVep, reverseComplement } from './vep.ts'

const res = (status: number, body: unknown, asText = false) =>
  new Response(asText ? String(body) : JSON.stringify(body), { status })

const httpError = (body: unknown) => new HttpError(400, 'HTTP 400', JSON.stringify(body))

describe('恒久的な API エラーの判定', () => {
  it('errorType / error を含む本文は再試行しない', () => {
    expect(isPermanentApiError('{"errorType":"HgvsParsingError"}')).toBe(true)
    expect(isPermanentApiError('{"error":"Unable to parse HGVS notation"}')).toBe(true)
  })
  it('構造化されていない本文は再試行の対象のまま', () => {
    expect(isPermanentApiError('<html>Internal Server Error</html>')).toBe(false)
    expect(isPermanentApiError('{"message":"busy"}')).toBe(false)
    expect(isPermanentApiError(undefined)).toBe(false)
  })
  it('Allele Registry の 500 + errorType は 1 回で諦める', async () => {
    const sleep = vi.fn(async (_ms: number) => {})
    const fetchImpl = vi.fn(async () => res(500, { errorType: 'InternalServerError', message: 'Unknown reference: NM_000546' }))
    await expect(fetchJson('https://x.test/a', { fetchImpl, sleep })).rejects.toBeInstanceOf(HttpError)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
  it('本文が HTML の 500 は従来どおり再試行する', async () => {
    const sleep = vi.fn(async (_ms: number) => {})
    const fetchImpl = vi.fn(async () => res(500, '<html>oops</html>', true))
    await expect(fetchJson('https://x.test/b', { fetchImpl, sleep, maxRetries: 2 })).rejects.toBeInstanceOf(HttpError)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })
  it('失敗応答の本文を HttpError に載せる', async () => {
    const fetchImpl = vi.fn(async () => res(400, { errorType: 'HgvsParsingError' }))
    const e = await fetchJson('https://x.test/c', { fetchImpl }).catch((x) => x)
    expect((e as HttpError).body).toContain('HgvsParsingError')
  })
})

describe('Allele Registry のエラー解釈', () => {
  it('応答本文から errorType を取り出す', () => {
    expect(registryErrorOf(httpError({ errorType: 'HgvsParsingError' }))?.errorType).toBe('HgvsParsingError')
    expect(registryErrorOf(new HttpError(500, 'HTTP 500', '<html>'))).toBeUndefined()
    expect(registryErrorOf(new Error('timeout'))).toBeUndefined()
  })
  it('解釈できない HGVS は書式の確認を促す', () => {
    expect(explainRegistryError(httpError({ errorType: 'HgvsParsingError' }), 'x:c.1A>G')).toContain('アミノ酸変化の併記')
  })
  it('参照塩基の不一致は実際の塩基を示す', () => {
    const m = explainRegistryError(
      httpError({ errorType: 'IncorrectReferenceAllele', referenceSequence: 'NM_004006.3', givenAllele: 'T', actualAllele: 'A' }),
      'NM_004006.3:c.806delT',
    )
    expect(m).toContain('該当位置は A')
    expect(m).toContain('入力は T')
  })
  it('転写産物の範囲外は HGVS.g での入力を促す', () => {
    expect(explainRegistryError(httpError({ errorType: 'IncorrectHgvsPosition' }), 'NM_000314.8:c.-1170C>T')).toContain('HGVS.g')
  })
  it('バージョンなしの参照配列はバージョン付与を促す', () => {
    expect(
      explainRegistryError(httpError({ errorType: 'InternalServerError', message: 'Unknown reference: NM_000546' }), 'NM_000546:c.743G>A'),
    ).toContain('バージョン付き')
  })
  it('構造化エラーでなければ言い換えない（HTTP のメッセージを残す）', () => {
    expect(explainRegistryError(new Error('timeout 20000ms'), 'x')).toBeUndefined()
  })
})

describe('旧表記の del / dup', () => {
  it('塩基を落とす', () => {
    expect(stripLegacyBases('NM_000277.3:c.806delT')).toBe('NM_000277.3:c.806del')
    expect(stripLegacyBases('NM_000059.4:c.68_69delAG')).toBe('NM_000059.4:c.68_69del')
    expect(stripLegacyBases('NM_000546.6:c.743dupG')).toBe('NM_000546.6:c.743dup')
  })
  it('挿入の塩基は残す（情報が失われるため）', () => {
    expect(stripLegacyBases('NM_000546.6:c.743_744insAT')).toBeUndefined()
    expect(stripLegacyBases('NM_000546.6:c.743_744delinsAT')).toBeUndefined()
  })
  it('落とす塩基がなければ undefined', () => {
    expect(stripLegacyBases('NM_000546.6:c.743G>A')).toBeUndefined()
  })
  it('塩基の不一致で失敗したら塩基を省いて引き直す', async () => {
    const ok = { '@id': 'http://reg.genome.network/allele/CA229778' }
    const fetchImpl = vi.fn(async (url: URL | RequestInfo) =>
      String(url).includes('delT')
        ? res(400, { errorType: 'IncorrectReferenceAllele', referenceSequence: 'NM_000277.3', givenAllele: 'T', actualAllele: 'A' })
        : res(200, ok),
    )
    const r = await fetchAlleleByHgvs('NM_000277.3:c.806delT', { fetchImpl })
    expect(r.status).toBe('ok')
    expect(r.retriedWith).toBe('NM_000277.3:c.806del')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
  it('引き直しても駄目なら最初の失敗を返す', async () => {
    const fetchImpl = vi.fn(async () => res(400, { errorType: 'IncorrectReferenceAllele', givenAllele: 'T', actualAllele: 'A' }))
    const r = await fetchAlleleByHgvs('NM_000277.3:c.806delT', { fetchImpl })
    expect(r.status).toBe('failed')
    if (r.status === 'failed') expect(r.error).toContain('一致しません')
  })
})

describe('VEP の座標からの HGVS.g 組み立て', () => {
  const vepRaw = (over: Record<string, unknown>) => [
    { input: 'x', seq_region_name: '17', start: 7674220, end: 7674220, strand: -1, allele_string: 'G/A', ...over },
  ]

  it('逆相補鎖を返す', () => {
    expect(reverseComplement('GGA')).toBe('TCC')
    expect(reverseComplement('-')).toBe('-')
  })
  it('マイナス鎖では転写産物の向きの塩基をゲノムの向きへ直す', () => {
    expect(parseVep(vepRaw({})).coords).toMatchObject({ chrom: '17', pos: 7674220, ref: 'C', alt: 'T' })
  })
  it('プラス鎖ではそのまま使う', () => {
    expect(parseVep(vepRaw({ strand: 1 })).coords).toMatchObject({ ref: 'G', alt: 'A' })
  })
  it('座標がなければ coords を付けない', () => {
    expect(parseVep([{ input: 'x' }]).coords).toBeUndefined()
  })
  it('置換・欠失・挿入・複合を組み立てる', () => {
    const c = (over: Record<string, unknown>) => parseVep(vepRaw(over)).coords!
    expect(genomicHgvsFromCoords(c({}), 'NC_000017.11')).toBe('NC_000017.11:g.7674220C>T')
    expect(genomicHgvsFromCoords(c({ allele_string: 'G/-' }), 'NC_000017.11')).toBe('NC_000017.11:g.7674220del')
    expect(genomicHgvsFromCoords(c({ start: 7674218, allele_string: 'GGA/-' }), 'NC_000017.11')).toBe(
      'NC_000017.11:g.7674218_7674220del',
    )
    // 挿入は VEP の慣習どおり start = end + 1
    expect(genomicHgvsFromCoords(c({ start: 7674220, end: 7674219, allele_string: '-/AC' }), 'NC_000017.11')).toBe(
      'NC_000017.11:g.7674219_7674220insGT',
    )
    expect(genomicHgvsFromCoords(c({ end: 7674221, allele_string: 'GG/A' }), 'NC_000017.11')).toBe(
      'NC_000017.11:g.7674220_7674221delinsT',
    )
  })
})
