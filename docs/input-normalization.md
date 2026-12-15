# 入力の正規化と Allele Registry 失敗時の回復

## 背景

バリアントの同定は ClinGen Allele Registry に依存している。Registry は HGVS の解釈が厳密で、
次の表記が混ざるだけで HTTP 400 / 500 を返し、**解析結果が何も出ない状態**になっていた。

実測（2026-12-15）で確認した失敗例:

| 照会した HGVS | 応答 |
| --- | --- |
| `NM_000546.6:c.743G>A (p.Arg248Gln)` | 400 `HgvsParsingError` |
| `NM_000546.6(TP53):c.743G>A` | 500 `Unknown reference`（括弧内の遺伝子名は解釈されない） |
| `NM_000546.6:c.743G>A `（末尾に空白） | 400 `HgvsParsingError` |
| `NM_004006.3:c.806delT`（旧表記） | 400 `IncorrectReferenceAllele`（given=T, found=A） |
| `NM_000546:c.743G>A`（バージョンなし） | 500 `Unknown reference` |
| `NM_000546.4:c.743G>A`（古いバージョン） | 500 `Unknown reference` |
| `NM_000314.8:c.-1170C>T`（転写産物の外側） | 400 `IncorrectHgvsPosition` |

ClinVar / ERepo の表示名をそのまま貼り付けると 1 番目と 2 番目に該当する。

## 対応

### 1. 照会前の正規化（`normalizeRawInput`）

- NFKC で全角英数字・全角記号を半角へ（日本語 IME 由来の `ｃ．７４３Ｇ＞Ａ`）
- ゼロ幅文字（U+200B〜U+200D, U+FEFF）・ノーブレークスペース・全角スペースの除去
- 前後の引用符の除去
- 末尾のアミノ酸変化の併記（`… (p.Arg248Gln)`）の除去

書き換えた内容は入力欄の下と解析結果の警告欄に出す。

### 2. 照会用 HGVS の組み立て（`queryHgvsOf`）

`raw` をそのまま投げず、`transcript:c.description` の形に組み立て直す。
これで括弧内の遺伝子名が落ちる。`chr17:g.…` は選択中のリファレンスゲノムの
RefSeq アクセッション（`accessionForChrom`）へ変換する。

### 3. エラーの言い換え（`explainRegistryError`）

`HttpError` に応答本文を載せ、`errorType` ごとに次の行動が分かる日本語にする。
「HTTP 400」とだけ出すのをやめる。

### 4. 旧表記の引き直し

`stripLegacyBases` で `c.806delT` → `c.806del` として 1 度だけ引き直す。
挿入（`ins` / `delins`）の塩基は情報が失われるため落とさない。

### 5. Ensembl VEP 経由の回復（`recoverViaVep`）

Registry で解決できない場合、VEP は HGVS の解釈が寛容なので
VEP で座標を確定させ、その座標の HGVS.g で Registry を引き直す。
これで CAid と VCEP 確定分類まで回復できる。

- HGVS.c を入力した場合、VEP の `allele_string` は**転写産物の向き**で返る。
  マイナス鎖（`strand: -1`）では逆相補に直してからゲノム表記を組み立てる
  （TP53 の SNV / del / ins で実測して確認）
- 転写産物のバージョンが古くてどちらも解決できない場合は、バージョンを外して
  現行版として 1 度だけ試し、**c. の番号づけが変わりうる旨を警告する**

### 6. 恒久的なエラーは再試行しない

Registry は入力が原因の失敗にも HTTP 500 を返す。応答本文が `errorType` / `error` を
含む構造化エラーなら再試行しない（`isPermanentApiError`）。

## 確認方法

```bash
npm run verify:resolve
```

実 API に対して上記の各表記を解析し、CAid まで到達できるかを出力する。
`NM_000314.8:c.-1170C>T` だけは Registry も VEP も HGVS.c からは座標を決められないため
解決できない（HGVS.g で入力すれば解析できる旨を警告に出す）。
