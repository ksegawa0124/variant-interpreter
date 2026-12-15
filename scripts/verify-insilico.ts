// in silico 予測（Ensembl VEP プラグイン）の実測確認。
// 実際の API を叩き、PP3 / BP4 / BP7 がどう判定されるかを表示する。
//   npm run verify:insilico
import { fetchVepByHgvs, spliceAiOf } from '../src/api/vep.ts'
import { inSilicoLines } from '../src/engine/insilico.ts'
import { selectTranscript } from '../src/engine/transcript.ts'

const CASES: Array<{ hgvs: string; note: string }> = [
  { hgvs: 'NM_000546.6:c.743G>A', note: 'TP53 ミスセンス（P と報告される）' },
  { hgvs: 'NM_000546.6:c.215C>G', note: 'TP53 p.Pro72Arg（一般的多型）' },
  { hgvs: 'NM_000277.3:c.1315+1G>A', note: 'PAH 正準ドナー部位' },
  { hgvs: 'NM_000277.3:c.1197A>T', note: 'PAH 同義置換' },
  { hgvs: 'NM_007294.4:c.5074G>C', note: 'BRCA1 スプライス領域のミスセンス' },
  { hgvs: 'NM_000277.3:c.1066-11G>A', note: 'PAH 深部イントロン（スプライス創出）' },
]

for (const c of CASES) {
  const r = await fetchVepByHgvs(c.hgvs, 'GRCh38')
  if (r.status === 'failed') {
    console.log(`\n${c.hgvs} (${c.note})\n  取得失敗: ${r.error}`)
    continue
  }
  const choice = selectTranscript(r.data.transcripts, { userTranscript: c.hgvs.split(':')[0] })
  const tc = choice?.tc ?? null
  if (tc && !tc.inSilico.spliceAi) {
    const s = spliceAiOf(r.data)
    if (s) tc.inSilico.spliceAi = s
  }
  console.log(`\n${c.hgvs} (${c.note})`)
  console.log(`  consequence: ${tc?.consequenceTerms.join(', ')}  transcript: ${tc?.transcriptId}`)
  console.log(`  scores: ${JSON.stringify(tc?.inSilico ?? {})}`)
  for (const l of inSilicoLines(tc, tc?.inSilico ?? {})) {
    console.log(`  - [${l.primary ? '主' : '副'}] ${l.label}: ${l.status}${l.strength ? `/${l.strength}` : ''} — ${l.reason}`)
  }
}
