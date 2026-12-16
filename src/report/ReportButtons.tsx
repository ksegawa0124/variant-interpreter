import { useMemo } from 'react'
import { ReportBlockedError, toJson, toText, type CnvReport, type SmallReport } from './report.ts'

function download(name: string, body: string, mime: string) {
  const url = URL.createObjectURL(new Blob([body], { type: `${mime};charset=utf-8` }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

/** レポートの書き出し（JSON / テキスト）。版情報のないデータソースがあれば出力せず理由を示す。 */
export function ReportButtons({ build, filename }: { build: () => SmallReport | CnvReport; filename: string }) {
  const built = useMemo(() => {
    try {
      return { report: build() }
    } catch (e) {
      return { error: e instanceof ReportBlockedError ? e.message : `レポートを作成できません: ${e instanceof Error ? e.message : String(e)}` }
    }
  }, [build])
  // ファイル名の時刻はレポート本体の生成時刻に合わせる。
  // 描画中に現在時刻を読まないよう、保存を押した時点で決める。
  const stampOf = (r: SmallReport | CnvReport) => r.generatedAt.slice(0, 19).replace(/[-:T]/g, '')
  const save = (kind: 'json' | 'txt') => {
    if (!built.report) return
    const name = `${filename}-${stampOf(built.report)}.${kind}`
    if (kind === 'json') download(name, toJson(built.report), 'application/json')
    else download(name, toText(built.report), 'text/plain')
  }
  return (
    <div className="report-buttons">
      <span className="muted">レポート（取得日時と各データソースの版を含みます）:</span>
      <button type="button" disabled={!built.report} onClick={() => save('json')}>JSON で保存</button>
      <button type="button" disabled={!built.report} onClick={() => save('txt')}>テキストで保存</button>
      {built.error && <p className="warn" role="alert">⚠ {built.error}</p>}
    </div>
  )
}
