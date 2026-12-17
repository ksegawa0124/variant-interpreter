import { useCallback, useMemo, useState } from 'react'
import { sourceLinks, type SourceLink } from './sourceLinks.ts'
import { ReportButtons } from './report/ReportButtons.tsx'
import { buildSmallReport } from './report/report.ts'
import { PM1_DOMAIN_DBS, SMALL_CODES, STRENGTH_LABEL, STRENGTH_POINTS, THRESHOLDS, type Strength } from './engine/rules.ts'
import { ErepoPanel } from './ErepoPanel.tsx'
import { TranscriptViz } from './viz/TranscriptViz.tsx'
import type { SmallAnalysis } from './engine/gather.ts'
import { acceptsManual, autoEvaluate, scoreSmall, type CodeEvaluation, type EvalState, type ManualMap, type ScoredCode } from './engine/small.ts'

const STATE_LABEL: Record<EvalState, string> = {
  met: '該当',
  not_met: '非該当',
  not_applicable: '適用外',
  no_evidence: 'エビデンスなし',
  not_evaluable: '評価不可',
  candidate: '候補 – 要確認',
  manual: '手動入力',
}

const CLASS_JA = { Pathogenic: '病的', 'Likely Pathogenic': '病的の可能性が高い', VUS: '意義不明', 'Likely Benign': '良性の可能性が高い', Benign: '良性' } as const
const CLASS_KEY = { Pathogenic: 'p', 'Likely Pathogenic': 'lp', VUS: 'vus', 'Likely Benign': 'lb', Benign: 'b' } as const

const STRENGTHS: Strength[] = ['supporting', 'moderate', 'strong', 'very_strong', 'standalone']

/** カードに直接出す注記の件数。これを超えた分は折りたたむ。 */
const NOTE_PREVIEW = 2

/**
 * エビデンスカードの並べ方。
 * 1) 自動で成立したもの 2) 人の確認・入力が要るもの 3) それ以外。
 * 半自動運用では 2) が「次にやること」なので、既定で開いて先に出す。
 *
 * 分類は自動判定の状態だけで決める。手動で採用してもカードが別の節へ
 * 動かないようにするため（チェックした直後に対象が飛ぶと操作しづらい）。
 */
type Group = 'auto' | 'todo' | 'off'

function groupOf(ev: CodeEvaluation): Group {
  if (ev.vcepNotApplicable) return 'off'
  if (ev.state === 'met') return 'auto'
  if (ev.state === 'candidate' || ev.state === 'manual' || ev.state === 'not_evaluable') return 'todo'
  return 'off'
}

const GROUP_TITLE: Record<Group, string> = {
  auto: '自動判定で成立した根拠',
  todo: '確認・入力が必要',
  off: '該当しなかった項目',
}

const GROUP_NOTE: Record<Group, string> = {
  auto: '公開データから自動で成立した項目です。',
  todo: '自動では判定できない項目です。資料を確認して採否と強度を入力してください（評価不可はデータを取得できなかったものです）。採用したものは上の合計点に反映されます。',
  off: '自動判定で成立しなかった、または適用対象外の項目です。資料で根拠を確認できた場合は手動で採用できます（合計点に反映され、警告とレポートに記録されます）。',
}

/** チェックボックスの文言。自動判定を覆す場合はそれと分かる言い方にする。 */
function adoptLabel(ev: CodeEvaluation): string {
  if (ev.vcepNotApplicable) return 'VCEP 仕様に反して手動で採用する'
  if (ev.state === 'candidate') return '採用する'
  if (ev.state === 'manual') return '該当する'
  return '手動で採用する'
}

function ManualControl({ ev, manual, onChange }: { ev: CodeEvaluation; manual: ManualMap; onChange: (m: ManualMap) => void }) {
  const m = manual[ev.id]
  const def = SMALL_CODES.find((c) => c.id === ev.id)!
  const options = def.direction === 'benign' ? STRENGTHS : STRENGTHS.filter((s) => s !== 'standalone')
  return (
    <div className="manual-ctl">
      <label>
        <input
          type="checkbox"
          checked={!!m?.met}
          onChange={(e) => onChange({ ...manual, [ev.id]: { ...m, met: e.target.checked } })}
        />
        {adoptLabel(ev)}
      </label>
      <select
        aria-label={`${ev.id} の強度`}
        value={m?.strength ?? ev.strength}
        onChange={(e) => onChange({ ...manual, [ev.id]: { met: !!m?.met, strength: e.target.value as Strength } })}
      >
        {options.map((s) => (
          <option key={s} value={s}>{STRENGTH_LABEL[s]}</option>
        ))}
      </select>
    </div>
  )
}

function CodeCard({ ev, scored, manual, onChange, links }: { ev: CodeEvaluation; scored: ScoredCode; manual: ManualMap; onChange: (m: ManualMap) => void; links: SourceLink[] }) {
  const def = SMALL_CODES.find((c) => c.id === ev.id)!
  const interactive = acceptsManual(ev)
  // 自動では成立しなかったもの（または VCEP で適用不可のもの）を人が採用した状態
  const overridden = interactive && scored.counted && (ev.vcepNotApplicable || (ev.state !== 'candidate' && ev.state !== 'manual'))
  const stateLabel = ev.vcepNotApplicable ? 'VCEP で適用不可' : STATE_LABEL[ev.state]
  return (
    <article id={`code-${ev.id}`} className={`code-card state-${ev.state}${scored.counted ? ' counted' : ''}${ev.vcepNotApplicable ? ' vcep-na' : ''}${overridden ? ' overridden' : ''}`}>
      <header>
        <strong>{ev.id}</strong>
        <span className={`dir ${def.direction}`}>{def.direction === 'pathogenic' ? '病的' : '良性'}</span>
        <span className="state">{overridden ? `${stateLabel} → 手動で採用` : stateLabel}</span>
        <span className="pts">
          {scored.counted ? `${STRENGTH_LABEL[scored.strength]} / ${scored.points > 0 ? '+' : ''}${scored.points} 点` : ''}
        </span>
      </header>
      <p className="title">{def.title}</p>
      {ev.reason && <p className="reason">{ev.reason}</p>}
      {/* 人が判断する項目には、採用の条件そのものを併記する */}
      {interactive && ev.state !== 'candidate' && <p className="muted">基準: {def.criterion}</p>}
      {ev.override && (
        <p className="override" role="note">
          ⚙ {ev.override.message}
        </p>
      )}
      {ev.notes.slice(0, NOTE_PREVIEW).map((n) => (
        <p key={n} className="note">{n}</p>
      ))}
      {ev.notes.length > NOTE_PREVIEW && (
        <details className="more-notes">
          <summary>参照値・注記をあと {ev.notes.length - NOTE_PREVIEW} 件表示</summary>
          {ev.notes.slice(NOTE_PREVIEW).map((n) => (
            <p key={n} className="note">{n}</p>
          ))}
        </details>
      )}
      {links.length > 0 && (
        <p className="source-links">出典: {links.map((l, i) => <span key={l.href}>{i > 0 && ' / '}<a href={l.href} target="_blank" rel="noreferrer">{l.label}</a></span>)}</p>
      )}
      {interactive && <ManualControl ev={ev} manual={manual} onChange={onChange} />}
      {/* 警告は操作した欄の下に出す（上に出すとチェックした直後にカードがずれる） */}
      {overridden && (
        <p className="warn" role="note">
          ⚠ {ev.vcepNotApplicable ? 'VCEP 仕様で適用不可とされているコードを採用しています。VCEP 仕様との整合を確認してください' : '自動判定を上書きして採用しています。採用の根拠を記録してください'}
        </p>
      )}
    </article>
  )
}

export function SmallResultView({ a, input }: { a: SmallAnalysis; input: string }) {
  const [manual, setManual] = useState<ManualMap>({})
  const [offOpen, setOffOpen] = useState(false)
  const evals = useMemo(() => (a.evidence ? autoEvaluate(a.evidence) : []), [a.evidence])
  const result = useMemo(() => scoreSmall(evals, manual), [evals, manual])
  const buildReport = useCallback(() => buildSmallReport(a, result, manual, input), [a, result, manual, input])

  const grouped = useMemo(() => {
    const out: Record<Group, Array<{ ev: CodeEvaluation; scored: ScoredCode }>> = { auto: [], todo: [], off: [] }
    for (const ev of result.evaluations) {
      const scored = result.scored.find((x) => x.id === ev.id)!
      out[groupOf(ev)].push({ ev, scored })
    }
    return out
  }, [result])
  // 入力待ちの件数は「まだ採点に入っていないもの」だけ数える
  const todo = useMemo(() => grouped.todo.filter(({ scored }) => !scored.counted), [grouped.todo])
  const counted = useMemo(
    () => result.scored.filter((x) => x.counted).map((scored) => ({
      id: scored.id,
      direction: SMALL_CODES.find((c) => c.id === scored.id)!.direction,
      label: STRENGTH_LABEL[scored.strength],
      points: scored.points,
    })),
    [result.scored],
  )
  // チップから畳まれた節の中のカードへ飛ぶときは、先に節を開いておく（閉じた <details> の中へはスクロールできない）
  const openGroupOf = (id: string) => {
    const el = document.getElementById(`code-${id}`)?.closest('details')
    if (el) el.open = true
  }
  const overrideCount = result.overrides.auto.length + result.overrides.vcep.length
  const tc = a.evidence?.transcript
  const pop = a.evidence?.population
  const failedSources = a.sources.filter((x) => x.status === 'failed').length

  const domainNames = [...new Set((tc?.domains ?? []).filter((d) => PM1_DOMAIN_DBS.includes(d.db)).map((d) => `${d.db}:${d.name}`))]
  const consequence = tc?.consequenceTerms.join(', ') ?? '—'
  const freq =
    pop?.status === 'ok'
      ? pop.data.present && pop.data.af !== undefined
        ? `gnomAD ${pop.data.version ?? '版不明'} 頻度 ${pop.data.af.toExponential(2)}（ホモ接合 ${pop.data.hom ?? '不明'}）`
        : `gnomAD ${pop.data.version ?? '版不明'} に記載なし`
      : pop
        ? '集団頻度: 取得失敗'
        : ''

  return (
    <section className="result" aria-label="解析結果">
      <h2>解析結果（SmallNV）</h2>

      <div className="variant-head">
        <dl>
          <dt>CAid</dt><dd>{a.allele?.caid ?? '—'}</dd>
          <dt>遺伝子</dt><dd>{a.evidence?.gene ?? '—'}</dd>
          <dt>転写産物</dt><dd>{tc ? `${tc.transcriptId}${tc.maneSelect ? `（${tc.maneSelect}）` : ''}` : '—'}<span className="muted">　{a.choice?.note}</span></dd>
          <dt>HGVS.c</dt><dd>{tc?.hgvsc ?? '—'}</dd>
          <dt>HGVS.p</dt><dd>{tc?.hgvsp ?? '—'}</dd>
          <dt>ゲノム座標</dt><dd>{a.genomicHgvs ?? '—'}（{a.genome}）</dd>
        </dl>
      </div>

      <ErepoPanel erepo={a.erepo} auto={a.evidence ? result.classification : undefined} />

      {a.alleleCandidates > 1 &&<p className="warn">⚠ 入力に対応するアレルが {a.alleleCandidates} 件あります。先頭の {a.allele?.caid} を使用しています（多アレル部位は HGVS で指定してください）</p>}
      {a.notes?.map((n) => (
        <p key={n} className="warn">⚠ {n}</p>
      ))}
      {a.fatal && <p className="warn" role="alert">⚠ {a.fatal}</p>}

      {a.evidence && (
        <>
          {a.erepo?.status === 'ok' && a.erepo.data.length > 0 && <p className="muted">以下は本アプリの自動判定（参考）です。専門家パネルの分類が優先されます。</p>}
          <div className="verdict">
            <span className={`badge badge-${CLASS_KEY[result.classification]}`}>
              {result.classification}（{CLASS_JA[result.classification]}）
            </span>
            <span className="total">合計 {result.total > 0 ? '+' : ''}{result.total} 点</span>
            <span className="muted">病的 +{result.pathogenicPoints} / 良性 {result.benignPoints}</span>
            {result.notEvaluable.length > 0 && <span className="provisional">暫定</span>}
            {overrideCount > 0 && <span className="provisional" title={[...result.overrides.auto, ...result.overrides.vcep].join(', ')}>手動で上書き {overrideCount} 件</span>}
          </div>
          {/* 採点に入ったコードを一覧で示し、長いカード列を読まなくても根拠が分かるようにする */}
          <p className="code-chips">
            {counted.length > 0
              ? counted.map((x) => (
                  <a key={x.id} className={`chip chip-${x.direction}`} href={`#code-${x.id}`} onClick={() => openGroupOf(x.id)}>
                    {x.id}_{x.label} {x.points > 0 ? '+' : ''}{x.points}
                  </a>
                ))
              : <span className="muted">採点に入った根拠はまだありません</span>}
            {todo.length > 0 && <a className="chip chip-todo" href="#group-todo">要確認・入力 {todo.length} 件</a>}
          </p>

          <ReportButtons build={buildReport} filename={`variant-report-${a.allele?.caid ?? 'small'}`} />

          <p className="brief">
            {consequence}
            {tc?.exon ? `　エクソン ${tc.exon}` : tc?.intron ? `　イントロン ${tc.intron}` : ''}
            {domainNames.length ? `　ドメイン: ${domainNames.join(', ')}` : ''}
            {freq ? `　${freq}` : ''}
          </p>

          {a.view?.status === 'ok' && (
            <TranscriptViz
              view={a.view.data} domainError={a.view.data.domainError}
              variantPos={Number(/g\.(\d+)/.exec(a.genomicHgvs ?? '')?.[1]) || undefined}
              proteinPos={tc?.proteinStart}
              change={tc ? { hgvsc: tc.hgvsc, hgvsp: tc.hgvsp, codons: tc.codons, aminoAcids: tc.aminoAcids } : undefined}
            />
          )}
          {a.view?.status === 'failed' && <p className="warn">⚠ エクソン構造の取得に失敗したため図を表示できません（{a.view.error}）。</p>}

          {result.warnings.filter((w) => !result.overrides.warnings.includes(w)).map((w) => (
            <p key={w} className="warn">⚠ {w}</p>
          ))}

          <h3 className="with-info">
            エビデンス
            {/* 既定値の説明は普段は畳み、ⓘ にカーソルを合わせた（または焦点を当てた）ときだけ出す */}
            <span className="info">
              <button type="button" className="info-mark" aria-label="判定に使う既定の閾値と点数" aria-describedby="evidence-defaults">
                ⓘ
              </button>
              <span className="tooltip" role="tooltip" id="evidence-defaults">
                既定の閾値: BA1 ≥ {THRESHOLDS.ba1Af}、BS1 ≥ {THRESHOLDS.bs1Af}、PM2 ≤ {THRESHOLDS.pm2Af}（または不在）、BS2 ホモ接合 ≥ {THRESHOLDS.bs2Hom}。
                VCEP 仕様がある遺伝子は強度を上書きし、頻度閾値は自動では置換せず要確認として表示します。
                点数: Supporting {STRENGTH_POINTS.supporting} / Moderate {STRENGTH_POINTS.moderate} / Strong {STRENGTH_POINTS.strong} / Very Strong {STRENGTH_POINTS.very_strong}。
              </span>
            </span>
          </h3>
          {(['auto', 'todo', 'off'] as const).map((g) => {
            const list = grouped[g]
            if (list.length === 0) return null
            const cards = (
              <div className="cards">
                {list.map(({ ev, scored }) => (
                  <CodeCard key={ev.id} ev={ev} scored={scored} manual={manual} onChange={setManual} links={sourceLinks(ev, a)} />
                ))}
              </div>
            )
            // 該当しなかった項目は既定で畳む（レポートには常に全件載る）。
            // 手動で採用したものがあれば件数を見出しに出し、畳んでいても気づけるようにする。
            if (g === 'off') {
              const adopted = list.filter(({ scored }) => scored.counted).length
              return (
                <details key={g} className="code-group" id={`group-${g}`} open={offOpen} onToggle={(e) => setOffOpen((e.currentTarget as HTMLDetailsElement).open)}>
                  <summary>{GROUP_TITLE[g]}（{list.length}）{adopted > 0 && <span className="adopted">　うち手動で採用 {adopted}</span>}</summary>
                  <p className="muted">{GROUP_NOTE[g]}</p>
                  {cards}
                </details>
              )
            }
            return (
              <section key={g} className="code-group" id={`group-${g}`}>
                <h4>{GROUP_TITLE[g]}（{list.length}）</h4>
                <p className="muted">{GROUP_NOTE[g]}</p>
                {cards}
              </section>
            )
          })}
        </>
      )}

      <details className="source-block" open={failedSources > 0}>
        <summary>
          データソースと取得時刻（{a.sources.length} 件中 {a.sources.length - failedSources} 件取得成功
          {failedSources > 0 ? `・${failedSources} 件失敗` : ''}）
        </summary>
      <table className="sources">
        <thead>
          <tr><th>ソース</th><th>状態</th><th>取得時刻 (UTC)</th><th>版</th></tr>
        </thead>
        <tbody>
          {a.sources.map((s, i) => (
            <tr key={`${s.name}-${i}`} className={s.status === 'failed' ? 'failed' : ''}>
              <td>{s.name}</td>
              <td>{s.status === 'ok' ? '取得済み' : `取得失敗: ${s.error}`}</td>
              <td>{s.fetchedAt.replace('T', ' ').slice(0, 19)}</td>
              <td>{s.version ?? '版不明'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </details>
    </section>
  )
}
