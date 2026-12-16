import { useEffect, useMemo, useState } from 'react'
import { parseVariantInput, type Genome } from './input/parseInput.ts'
import { routeInput, type Engine } from './input/route.ts'
import { analyzeSmall, type SmallAnalysis } from './engine/gather.ts'
import { SmallResultView } from './SmallResult.tsx'
import { CnvResultView } from './CnvResult.tsx'
import { analyzeCnv, toCnvRegion, type CnvAnalysis } from './cnv/gather.ts'
import { loadSettings, saveSettings, sanitizeSettings, type Settings } from './settings.ts'
import { CITATION_NOTE, CLINGEN_RESOURCES, GUIDELINES, doiUrl, type Citation } from './citations.ts'
import './App.css'

export const DISCLAIMER =
  '本アプリは研究および解釈支援を目的とします。診断行為には用いず、最終判断は資格を持つ担当者が行ってください。'

export const PRIVACY_NOTICE =
  '外部 API をブラウザから直接呼び出します。患者個人情報は一切入力しないでください。'

const ENGINE_LABEL: Record<Engine, string> = {
  small: 'SmallNV エンジン（ACMG/AMP）',
  cnv: 'CNV エンジン（ClinGen 2019 技術標準）',
  deferred: '解決後に判定',
  invalid: '判別不能',
}

const KIND_LABEL = {
  hgvs_c: 'HGVS.c',
  hgvs_g: 'HGVS.g',
  rsid: 'rsID',
  caid: 'ClinGen CAid',
  cnv: 'CNV 座標',
  iscn: 'ISCN',
  unknown: '不明',
} as const

// 出典 1 件。リソース名はリンクにし、原著がある場合は DOI も併記する。
function CitationItem({ c }: { c: Citation }) {
  return (
    <li>
      <a href={c.url} target="_blank" rel="noreferrer noopener">
        {c.name}
      </a>
      <span className="muted">　{c.use}</span>
      {c.reference && (
        <div className="reference">
          {c.reference}
          {c.doi && (
            <>
              {' '}
              <a href={doiUrl(c.doi)} target="_blank" rel="noreferrer noopener">
                doi:{c.doi}
              </a>
            </>
          )}
        </div>
      )}
    </li>
  )
}

function App() {
  const [settings, setSettings] = useState<Settings>(loadSettings)
  const [showSettings, setShowSettings] = useState(false)
  const [genome, setGenome] = useState<Genome>(settings.defaultGenome)
  const [transcript, setTranscript] = useState('')
  const [gene, setGene] = useState('')
  const [variant, setVariant] = useState('')
  const [submitted, setSubmitted] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<{ stage: string; index: number; total: number } | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [formOpen, setFormOpen] = useState(true)
  const [analysis, setAnalysis] = useState<SmallAnalysis | null>(null)
  const [cnv, setCnv] = useState<CnvAnalysis | null>(null)
  const [cnvError, setCnvError] = useState<string | null>(null)

  // 解析中は経過秒を出す（外部 API 待ちが 20 秒を超えることがあるため）
  useEffect(() => {
    if (!busy) return
    const t = setInterval(() => setElapsed((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [busy])

  const parsed = useMemo(() => parseVariantInput(variant), [variant])
  const route = useMemo(() => routeInput(parsed, genome, settings), [parsed, genome, settings])

  // 空欄時の自動補完を表示する（実際の解決は Allele Registry / MANE 検索の結果で置き換える）
  const resolvedGenomeNote = genome === 'GRCh38' ? 'GRCh38/hg38（既定）' : 'GRCh37/hg19'
  const geneHint = gene || (parsed.kind === 'hgvs_c' && parsed.gene) || ''

  const applySettings = (s: Settings) => {
    const clean = sanitizeSettings(s)
    setSettings(clean)
    saveSettings(clean)
  }

  return (
    <>
      <header className="app-disclaimer" role="note">
        {DISCLAIMER}
      </header>
      <main>
        <div className="title-row">
          <h1>Variant Interpretation Supporter</h1>
          <button type="button" onClick={() => setShowSettings(true)}>
            設定
          </button>
        </div>
        <p>ClinGen 公開リソースに基づく遺伝子バリアント解釈支援（開発中: Phase 9）</p>

        <details className="input-block" open={formOpen} onToggle={(e) => setFormOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary>
          {submitted && !formOpen ? <>入力: <strong>{submitted}</strong>　（開いて変更）</> : '入力'}
        </summary>
        <form
          className="home-form"
          onSubmit={(e) => {
            e.preventDefault()
            const v = variant.trim()
            if (!v) return
            setSubmitted(v)
            setAnalysis(null)
            setCnv(null)
            setCnvError(null)
            setProgress(null)
            setElapsed(0)
            setFormOpen(false)
            if (route.engine === 'cnv') {
              const t = toCnvRegion(parsed, genome)
              if ('error' in t) return setCnvError(t.error)
              setBusy(true)
              analyzeCnv(t.region, route.genome ?? t.genome, (stage, index, total) => setProgress({ stage, index, total }))
                .then(setCnv)
                .catch((err) => setCnvError(`予期しないエラー: ${err}`))
                .finally(() => setBusy(false))
              return
            }
            if (route.engine !== 'small') return
            setBusy(true)
            analyzeSmall(parsed, genome, gene.trim() || undefined, transcript.trim() || undefined, (stage, index, total) =>
              setProgress({ stage, index, total }),
            )
              .then(setAnalysis)
              .catch((err) => setAnalysis({ genome, allele: null, alleleCandidates: 0, vep: null, choice: null, evidence: null, sources: [], fatal: `予期しないエラー: ${err}` }))
              .finally(() => setBusy(false))
          }}
        >
          <label>
            リファレンスゲノム
            <select value={genome} onChange={(e) => setGenome(e.target.value as Genome)}>
              <option value="GRCh38">GRCh38/hg38</option>
              <option value="GRCh37">GRCh37/hg19</option>
            </select>
          </label>
          <label>
            参照配列（任意）
            <input
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              placeholder="NM_*******.*　未入力なら MANE Select を自動検索"
            />
          </label>
          <label>
            遺伝子（任意）
            <input
              value={gene}
              onChange={(e) => setGene(e.target.value)}
              placeholder={geneHint || 'BRCA1, TSC2, SCN4A など　未入力なら HGVS から解決'}
            />
          </label>
          <label>
            バリアントの詳細（必須）
            <input
              value={variant}
              onChange={(e) => setVariant(e.target.value)}
              placeholder="NM_000546.6:c.743G>A / rs11540652 / chr7:72663000-74133000 DEL"
              required
            />
            <small className="muted">
              ClinVar の表示名（NM_000546.6(TP53):c.743G&gt;A (p.Arg248Gln)）、全角文字、旧表記の delT もそのまま貼り付けられます
            </small>
          </label>
          <p className="privacy-notice">{PRIVACY_NOTICE}</p>
          <button type="submit" disabled={route.engine === 'invalid' || !variant.trim()}>
            解析
          </button>
        </form>
        </details>

        {variant.trim() && (
          <section className="detect" aria-live="polite">
            <p>
              判別: <strong>{KIND_LABEL[parsed.kind]}</strong>　→　<strong>{ENGINE_LABEL[route.engine]}</strong>
            </p>
            <p className="muted">
              {route.reason}（ゲノム: {route.genome ?? resolvedGenomeNote}）
            </p>
            {parsed.notes?.map((n) => (
              <p key={n} className="muted">
                {n}
              </p>
            ))}
            {route.warnings.map((w) => (
              <p key={w} className="warn">
                ⚠ {w}
              </p>
            ))}
          </section>
        )}

        {busy && (
          <div className="progress" role="status" aria-live="polite">
            <p>
              <span className="spinner" aria-hidden="true" />
              解析中… {progress ? `${progress.index}/${progress.total}` : ''}　{progress?.stage ?? '外部 API を呼び出しています'}
              <span className="muted">　{elapsed} 秒</span>
            </p>
            <div className="bar" aria-hidden="true">
              <span style={{ width: `${progress ? (progress.index / progress.total) * 100 : 5}%` }} />
            </div>
          </div>
        )}
        {submitted && !busy && route.engine === 'small' && analysis && <SmallResultView key={submitted} a={analysis} input={submitted} />}
        {cnvError && <p className="warn" role="alert">⚠ {cnvError}</p>}
        {submitted && !busy && route.engine === 'cnv' && cnv && <CnvResultView key={submitted} a={cnv} />}
        {submitted && !busy && route.engine !== 'small' && route.engine !== 'cnv' && route.engine !== 'invalid' && (
          <p className="muted">「{submitted}」は {ENGINE_LABEL[route.engine]} の対象です。このエンジンは後続フェーズで接続します。</p>
        )}

        <footer className="citations">
          <h2>出典（Citation）</h2>
          <h3>ClinGen の公開リソース</h3>
          <ul>{CLINGEN_RESOURCES.map((c) => <CitationItem key={c.name} c={c} />)}</ul>
          <h3>判定基準</h3>
          <ul>{GUIDELINES.map((c) => <CitationItem key={c.name} c={c} />)}</ul>
          <p className="muted">{CITATION_NOTE}</p>
        </footer>
      </main>

      {showSettings && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="設定">
          <div className="dialog">
            <h2>設定</h2>
            <label>
              CNV 振り分け閾値（bp。この長さ以上の del/dup を CNV エンジンへ）
              <input
                type="number"
                min={1}
                value={settings.cnvThresholdBp}
                onChange={(e) => applySettings({ ...settings, cnvThresholdBp: Number(e.target.value) })}
              />
            </label>
            <label>
              既定のリファレンスゲノム
              <select
                value={settings.defaultGenome}
                onChange={(e) => applySettings({ ...settings, defaultGenome: e.target.value as Genome })}
              >
                <option value="GRCh38">GRCh38/hg38</option>
                <option value="GRCh37">GRCh37/hg19</option>
              </select>
            </label>
            <button type="button" onClick={() => setShowSettings(false)}>
              閉じる
            </button>
          </div>
        </div>
      )}
    </>
  )
}

export default App
