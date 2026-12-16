# Variant Interpretation Supporter

ClinGen の公開リソースに基づく遺伝子バリアント解釈支援（静的 SPA / Vite + React + TypeScript）。

- SmallNV エンジン: ACMG/AMP + ClinGen SVI ポイント方式
- CNV エンジン: ACMG/ClinGen CNV 技術標準 2019

本アプリは研究および解釈支援を目的とします。診断行為には用いず、最終判断は資格を持つ担当者が行ってください。
外部 API をブラウザから直接呼び出すため、患者個人情報は一切入力しないでください。

## 出典（Citation）

作成にあたり基にした ClinGen の公開リソース:

- [ClinGen（Clinical Genome Resource）](https://clinicalgenome.org/) — 本アプリ全体が依拠するナレッジベース
  Rehm HL, Berg JS, Brooks LD, et al. ClinGen — the Clinical Genome Resource. N Engl J Med. 2015;372(23):2235–2242. [doi:10.1056/NEJMsr1406261](https://doi.org/10.1056/NEJMsr1406261)
- [ClinGen Allele Registry](https://reg.clinicalgenome.org/) — 入力の正規化、CAid の採番、ゲノム座標と外部 ID の解決
  Pawliczek P, Patel RY, Ashmore LR, et al. ClinGen Allele Registry links information about genetic variants. Hum Mutat. 2018;39(11):1690–1701. [doi:10.1002/humu.23637](https://doi.org/10.1002/humu.23637)
- [ClinGen Evidence Repository（ERepo）](https://erepo.clinicalgenome.org/evrepo/) — 専門家パネル（VCEP）による確定分類の照合
- [ClinGen Criteria Specification Registry（CSpec）](https://cspec.genome.network/cspec/ui/svi/) — 遺伝子ごとの VCEP 仕様（コードの強度上書き・適用除外）
- [ClinGen Dosage Sensitivity Map](https://search.clinicalgenome.org/kb/gene-dosage) — CNV エンジンの haploinsufficiency / triplosensitivity スコア
  Riggs ER, Church DM, Hanson K, et al. Towards an evidence-based process for the clinical interpretation of copy number variation. Clin Genet. 2012;81(5):403–412. [doi:10.1111/j.1399-0004.2011.01818.x](https://doi.org/10.1111/j.1399-0004.2011.01818.x)
- [ClinGen Gene-Disease Validity](https://search.clinicalgenome.org/kb/gene-validity) — 遺伝子と疾患の関連の確からしさ
  Strande NT, Riggs ER, Buchanan AH, et al. Evaluating the clinical validity of gene-disease associations: an evidence-based framework developed by the Clinical Genome Resource. Am J Hum Genet. 2017;100(6):895–906. [doi:10.1016/j.ajhg.2017.04.015](https://doi.org/10.1016/j.ajhg.2017.04.015)

判定基準:

- Richards S, Aziz N, Bale S, et al. Standards and guidelines for the interpretation of sequence variants: a joint consensus recommendation of the American College of Medical Genetics and Genomics and the Association for Molecular Pathology. Genet Med. 2015;17(5):405–424. [doi:10.1038/gim.2015.30](https://doi.org/10.1038/gim.2015.30)
- Riggs ER, Andersen EF, Cherry AM, et al. Technical standards for the interpretation and reporting of constitutional copy-number variants: a joint consensus recommendation of the American College of Medical Genetics and Genomics (ACMG) and the Clinical Genome Resource (ClinGen). Genet Med. 2020;22(2):245–257. [doi:10.1038/s41436-019-0686-8](https://doi.org/10.1038/s41436-019-0686-8)
- Tavtigian SV, Harrison SM, Boucher KM, Biesecker LG. Fitting a naturally scaled point system to the ACMG/AMP variant classification guidelines. Hum Mutat. 2020;41(10):1734–1737. [doi:10.1002/humu.24088](https://doi.org/10.1002/humu.24088)
- Pejaver V, Byrne AB, Feng BJ, et al. Calibration of computational tools for missense variant pathogenicity classification and ClinGen recommendations for PP3/BP4 criteria. Am J Hum Genet. 2022;109(12):2163–2177. [doi:10.1016/j.ajhg.2022.10.013](https://doi.org/10.1016/j.ajhg.2022.10.013)

本アプリは ClinGen の公開リソースと上記ガイドラインに基づいて実装した非公式のツールであり、ClinGen が作成・承認したものではありません。
解析ごとに参照した各データソースの取得日時と版は、結果画面の「データソースと取得時刻」とレポートに記録されます。

出典の定義は [`src/citations.ts`](src/citations.ts) に一元化してあり、画面フッターとレポートはそこから生成されます。

## 開発

```sh
npm install
npm run dev        # 開発サーバ
npm test           # Vitest
npm run lint       # oxlint
npm run build      # 本番ビルド（dist/）
```

外部 API への疎通確認用スクリプト:

```sh
npm run verify:apis       # 各 API の CORS と応答
npm run verify:resolve    # 入力解決
npm run verify:insilico   # Ensembl VEP の in silico プラグイン
npm run validate:erepo    # ERepo の確定分類との突き合わせ（docs/erepo-validation.md を更新）
```
