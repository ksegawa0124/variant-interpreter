# 集団頻度（gnomAD GroupMax Filtering AF）

## 背景

BA1 / BS1 / PM2 / BS2 の頻度は MyVariant.info 経由で取得していた。これには 2 つの問題があった。

1. **版が古い**: MyVariant.info の gnomAD インデックスは v2.1.1 のままで、最新リリースに追随しない
2. **指標が違う**: ClinGen の VCEP は閾値を **GroupMax Filtering Allele Frequency（FAF95）** で
   定義しているのに、生のアレル頻度（popmax）で判定していた

FAF95 は「集団別頻度の 95% 信頼区間下限の最大値」で、観測数が少ない集団の見かけ上の高頻度を
取り除いた値である。生の頻度で判定すると、創始者バリアントのように特定集団で頻度が高い
病的バリアントに BS1 が誤って付き、PM2 が落ちる。

実測例（BRCA1 c.68_69del、アシュケナージ創始者バリアント）:

| 指標 | 値 | PM2（≤0.0001）の判定 |
| --- | --- | --- |
| 集団最大の生頻度（asj） | 0.00416 | 非該当（誤り） |
| GroupMax Filtering AF 95%（nfe） | 2.48e-5 | **該当（正しい）** |

## 対応

### 1. gnomAD 公式 GraphQL API を一次ソースにする

- エンドポイント: `POST https://gnomad.broadinstitute.org/api`
- CORS: `Access-Control-Allow-Origin: *`（2026-12-15 実測）。プロキシは不要
- データセット: GRCh38 → `gnomad_r4`、GRCh37 → `gnomad_r2_1`
  （`gnomad_r4_1` は API の enum に存在しない）
- v4 は exome と genome を統合した `joint` を返すため、`joint.faf95.popmax` を最優先で使う。
  無ければ exome / genome の faf95 のうち大きい方を使い、どちらから採ったかを画面に残す
- 「Variant not found」は失敗ではなく**未収載（頻度 0）**として扱う。
  これにより gnomAD に無いバリアントでも PM2 が評価できる

### 2. variantId は Allele Registry の相互参照から取る

gnomAD の variantId（`17-43124027-ACT-A`）は indel の左寄せ正規化の仕方で表記が変わるため、
自前で組み立てず Allele Registry の `externalRecords.gnomAD_4` / `gnomAD_3` / `gnomAD_2` を使う。
相互参照が無い場合は **SNV に限り**座標から組み立てる（indel では照会しない）。

### 3. 失敗しても解析を止めない

gnomAD の取得に失敗した、または variantId を特定できない場合は、
MyVariant.info の生の頻度へ自動的に落とし、該当コードの注記に

> GroupMax Filtering AF（faf95）を取得できないため生の頻度で判定しています。
> VCEP の閾値は faf95 で定義されるため要確認

を必ず表示する。どちらのソースを使ったかはコードカードの「出典」とデータソース表に出る。

## 確認方法

```
npm run verify:apis
```

gnomAD については、収載バリアント（faf95 が返ること）と未収載バリアント
（failed ではなく present=false になること）の両方を確認する。
