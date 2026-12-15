// 手動検証スクリプト（CI では実行しない）: npm run verify:resolve
// 外部 API が HTTP 400 / 500 を返しやすい入力表記を、実 API で解決できるか確認する。
import { analyzeSmall } from '../src/engine/gather.ts'
import { parseVariantInput } from '../src/input/parseInput.ts'

const CASES: Array<{ label: string; input: string; gene?: string }> = [
  { label: 'ClinVar / ERepo の表示名（アミノ酸変化を併記）', input: 'NM_000546.6(TP53):c.743G>A (p.Arg248Gln)' },
  { label: '括弧内の遺伝子名のみ', input: 'NM_000546.6(TP53):c.743G>A' },
  { label: '全角文字（日本語 IME 由来）', input: 'ＮＭ＿０００５４６．６：ｃ．７４３Ｇ＞Ａ' },
  { label: '前後の空白と引用符', input: '  "NM_000546.6:c.743G>A"  ' },
  { label: '旧表記の欠失（塩基を併記）', input: 'NM_000277.3:c.806delT', gene: 'PAH' },
  { label: '染色体名の HGVS.g', input: 'chr17:g.7674220C>T' },
  { label: '古い転写産物バージョン', input: 'NM_000546.4:c.743G>A' },
  { label: '転写産物の外側（解決できない想定）', input: 'NM_000314.8:c.-1170C>T' },
]

for (const c of CASES) {
  console.log(`--- ${c.label}`)
  console.log(`    入力: ${JSON.stringify(c.input)}`)
  const p = parseVariantInput(c.input)
  const a = await analyzeSmall(p, 'GRCh38', c.gene)
  const ar = a.sources.find((s) => s.name === 'ClinGen Allele Registry')
  console.log(`    CAid: ${a.allele?.caid ?? '-'} / 遺伝子: ${a.evidence?.gene ?? '-'} / HGVS.c: ${a.choice?.tc.hgvsc ?? '-'}`)
  console.log(`    Allele Registry: ${ar?.status === 'ok' ? '取得成功' : `取得失敗 — ${ar?.error ?? '未照会'}`}`)
  for (const n of a.notes ?? []) console.log(`    注記: ${n}`)
  if (a.fatal) console.log(`    中断: ${a.fatal}`)
}
