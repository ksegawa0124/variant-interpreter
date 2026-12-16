# in silico 予測（Ensembl VEP プラグイン）

## 背景

当初の実装は in silico 予測を次のように扱っていた。

- PP3 / BP4: MyVariant.info 経由の **REVEL のみ**。ミスセンス以外は「適用しない」で終了
- BP7: Broad の SpliceAI lookup API（接続が不安定）を同義置換のときだけ照会
- スプライスバリアントに対する PP3 は未対応

このため、正準スプライス部位や深部イントロンのバリアントでは計算論的証拠が一切付かず、
逆にタンパク切断型でも条件次第で BP4 が付きうる状態だった。

## 対応

### 1. スコアの取得を Ensembl VEP のプラグインに一本化

`fetchVepByHgvs` に次のプラグインを付ける（1 リクエストで全部取得できる）。

```
SpliceAI=1&AlphaMissense=1&CADD=1&Conservation=1&MaxEntScan=1&dbscSNV=1
&dbNSFP=REVEL_score,BayesDel_addAF_score,phyloP100way_vertebrate,GERP%2B%2B_RS,Ensembl_transcriptid
```

- dbNSFP は転写産物ごとの値をカンマ区切りで返すため、`Ensembl_transcriptid` の並びで
  対象転写産物に対応づける（対応づけられない場合は最大値を採り「要確認」を立てる）
- SpliceAI はバリアント単位の予測なので、選択した転写産物に付いていなければ
  他の転写産物の値を流用する（`spliceAiOf`）
- プラグイン付きの応答は 30 秒を超えることがあるためタイムアウトを 90 秒にした
- Broad の SpliceAI lookup は、**VEP に事前計算値が無く**、かつスプライスが論点になる
  バリアント型のときだけ補完として呼ぶ（公開 API の利用上限に配慮）
- MyVariant.info の REVEL は、VEP の dbNSFP に値が無いときの補完として残す

GRCh38 / GRCh37 の両エンドポイントで利用できることを実測（2026-12-15）で確認した。

| 照会した HGVS | consequence | 取得できたスコア |
| --- | --- | --- |
| `NM_000546.6:c.743G>A` | missense | REVEL 0.934 / AlphaMissense 0.9963 / CADD 28.4 / phyloP 6.163 / GERP 3.65 / SpliceAI 0 |
| `NM_000546.6:c.215C>G` | missense | REVEL 0.368 / AlphaMissense 0.0724 / CADD 12.91 |
| `NM_000277.3:c.1315+1G>A` | splice_donor | SpliceAI 0.94 / MaxEntScan 9.49→1.31 / dbscSNV ada 1.00 |
| `NM_000277.3:c.1197A>T` | synonymous + splice_region | SpliceAI 0.43 / dbscSNV rf 0.71 |
| `NM_007294.4:c.5074G>C` | missense + splice_region | REVEL 0.815 / SpliceAI 0.74 |
| `NM_000277.3:c.1066-11G>A` | intron | SpliceAI 0.98 / MaxEntScan 3.16→-2.79 |

### 2. 2 本の証拠線に分けて評価する（`src/engine/insilico.ts`）

PP3 / BP4 は性質の違う 2 本の線を持つ。これを独立に評価し、コード側は結果を組み合わせる。

| 線 | 一次の予測器 | 代替 |
| --- | --- | --- |
| ミスセンス予測 | REVEL（Pejaver 2022 の較正閾値） | AlphaMissense（Supporting 上限・要確認） |
| スプライス予測 | SpliceAI（0.2 / 0.5 / 0.8 → Supporting / Moderate / Strong、≤0.1 で影響なし） | MaxEntScan の低下量・dbscSNV（Supporting 上限・要確認、病的側のみ） |

どちらの線が「主たる論点」かは consequence で決める。

- ミスセンス → ミスセンス予測が主。スプライス予測は参考（これだけで BP4 を付けない）
- 同義置換・イントロン・UTR → スプライス予測が主
- 正準スプライス部位（`splice_donor_variant` / `splice_acceptor_variant`）→
  PP3 には使うが、予測が低いことだけで BP4 は自動では付けない（PVS1 の領域のため）
- タンパク切断型（`stop_gained` / `frameshift_variant` / `start_lost` / `transcript_ablation`）→
  in silico の線を立てない。PVS1 で評価する

組み合わせの規則:

- **PP3**: いずれかの線が病的なら、最も強い強度で適用する（SVI の推奨に従い Strong が上限）
- **BP4**: 病的側の線が 1 本も無く、主たる線が良性のときだけ適用する。
  良性側の上限は Pejaver 2022 の較正表そのもの（REVEL ≤0.003 の Very Strong を含む）
- 取得できなかった線があるときは、その旨を注記に残して人の判断に委ねる

### 3. 「スコアが無い」と「取得に失敗した」を区別する

仕様の要件どおり、取得失敗を「エビデンスなし」と混同しない。

- 主たる線のスコアが**存在しない** → `no_evidence`（エビデンスなし）
- 主たる線の**取得に失敗した** → `not_evaluable`（評価不可）

### 4. BP7 を ACMG の定義どおりにした

BP7 は「スプライスに影響せず、かつ塩基が高度に保存されていない同義置換」である。
従来は保存性を見ておらず、スプライス予測だけで成立していた。

- 対象を同義置換とイントロンに広げ、スプライス領域内（`splice_region_variant` 等）は除外
- スプライス予測が良性（SpliceAI ≤0.1）であることに加え、保存性が
  phyloP100way ≤1.0 → GERP++ ≤2.0 → Ensembl EPO ≤2.0 の順でフォールバック判定
- どちらも取得できなければ `not_evaluable`（評価不可）

## 確認方法

```
npm run verify:insilico
```

実際の Ensembl VEP を叩き、上表のバリアントについて取得できたスコアと
2 本の線の判定を表示する。

## 変更の影響（ERepo との突き合わせ）

in silico の変更と[頻度の変更](./population-frequency.md)の前後で、同じ 12 件
（TP53 / PAH 各 6 件）を `npm run validate:erepo -- TP53,PAH 6` で比べた。
一致件数は変わらず（完全一致 4 / 方向のみ一致 1 / 食い違い 7）、内訳が次のように動いた。

| CAid | ERepo | 変更前の自動判定 | 変更後 | 評価 |
| --- | --- | --- | --- | --- |
| TP53 CA000076 | Likely Benign | VUS（+1, PM2） | VUS（0, コードなし） | faf95 で PM2 の誤適用が消えた |
| PAH CA6748843 | Likely Benign | Likely Benign（-1, BP7） | Likely Benign（-6, BS2 BP4 BP7） | gnomAD v4 のホモ接合数と BP4 が加わり根拠が厚くなった |
| PAH CA220578 | VUS | VUS（+1, PM2） | VUS（+2, PP3） | faf95 で PM2 が外れ、スプライス予測で PP3 が付いた |

残る食い違いは、いずれも ERepo 側が PVS1 / PS3 / PM3 / PP4 など
**本アプリが手動入力に委ねているコード**を採用しているケースで、
自動判定が VUS に留まることによる（設計どおりの挙動）。
