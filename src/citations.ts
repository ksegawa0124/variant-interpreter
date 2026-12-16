// 本アプリが依拠している ClinGen の公開リソースと、判定基準の原著。
// 画面フッターと README の両方がこの定義を唯一の出典とする。
// 解析ごとの取得日時・版は結果画面の「データソースと取得時刻」に出る（ここは恒久的な引用）。

export interface Citation {
  /** リソース名または文献の短い見出し */
  name: string
  /** 本アプリでの用途 */
  use: string
  /** 一次 URL */
  url: string
  /** 出版物としての引用（ある場合のみ） */
  reference?: string
  /** 引用文献の DOI（ある場合のみ） */
  doi?: string
}

/** ClinGen が公開しているリソースのうち、本アプリが実際に参照しているもの。 */
export const CLINGEN_RESOURCES: Citation[] = [
  {
    name: 'ClinGen（Clinical Genome Resource）',
    use: '本アプリ全体が依拠するナレッジベース',
    url: 'https://clinicalgenome.org/',
    reference:
      'Rehm HL, Berg JS, Brooks LD, et al. ClinGen — the Clinical Genome Resource. N Engl J Med. 2015;372(23):2235–2242.',
    doi: '10.1056/NEJMsr1406261',
  },
  {
    name: 'ClinGen Allele Registry',
    use: '入力の正規化、CAid の採番、ゲノム座標と外部 ID の解決',
    url: 'https://reg.clinicalgenome.org/',
    reference:
      'Pawliczek P, Patel RY, Ashmore LR, et al. ClinGen Allele Registry links information about genetic variants. Hum Mutat. 2018;39(11):1690–1701.',
    doi: '10.1002/humu.23637',
  },
  {
    name: 'ClinGen Evidence Repository（ERepo）',
    use: '専門家パネル（VCEP）による確定分類の照合',
    url: 'https://erepo.clinicalgenome.org/evrepo/',
  },
  {
    name: 'ClinGen Criteria Specification Registry（CSpec）',
    use: '遺伝子ごとの VCEP 仕様（コードの強度上書き・適用除外）',
    url: 'https://cspec.genome.network/cspec/ui/svi/',
  },
  {
    name: 'ClinGen Dosage Sensitivity Map',
    use: 'CNV エンジンの haploinsufficiency / triplosensitivity スコア',
    url: 'https://search.clinicalgenome.org/kb/gene-dosage',
    reference:
      'Riggs ER, Church DM, Hanson K, et al. Towards an evidence-based process for the clinical interpretation of copy number variation. Clin Genet. 2012;81(5):403–412.',
    doi: '10.1111/j.1399-0004.2011.01818.x',
  },
  {
    name: 'ClinGen Gene-Disease Validity',
    use: '遺伝子と疾患の関連の確からしさ（分類の参考情報）',
    url: 'https://search.clinicalgenome.org/kb/gene-validity',
    reference:
      'Strande NT, Riggs ER, Buchanan AH, et al. Evaluating the clinical validity of gene-disease associations: an evidence-based framework developed by the Clinical Genome Resource. Am J Hum Genet. 2017;100(6):895–906.',
    doi: '10.1016/j.ajhg.2017.04.015',
  },
]

/** 判定ロジックの根拠にしているガイドライン・較正論文。 */
export const GUIDELINES: Citation[] = [
  {
    name: 'ACMG/AMP 2015（SmallNV エンジンの基準）',
    use: 'PVS1〜BP7 のコード体系',
    url: 'https://doi.org/10.1038/gim.2015.30',
    reference:
      'Richards S, Aziz N, Bale S, et al. Standards and guidelines for the interpretation of sequence variants: a joint consensus recommendation of the American College of Medical Genetics and Genomics and the Association for Molecular Pathology. Genet Med. 2015;17(5):405–424.',
    doi: '10.1038/gim.2015.30',
  },
  {
    name: 'ACMG/ClinGen CNV 技術標準 2019（CNV エンジンの基準）',
    use: 'セクション 1〜5 の採点',
    url: 'https://doi.org/10.1038/s41436-019-0686-8',
    reference:
      'Riggs ER, Andersen EF, Cherry AM, et al. Technical standards for the interpretation and reporting of constitutional copy-number variants: a joint consensus recommendation of the American College of Medical Genetics and Genomics (ACMG) and the Clinical Genome Resource (ClinGen). Genet Med. 2020;22(2):245–257.',
    doi: '10.1038/s41436-019-0686-8',
  },
  {
    name: 'ClinGen SVI ポイント方式',
    use: 'Supporting 1 / Moderate 2 / Strong 4 / Very Strong 8 の合算と分類',
    url: 'https://doi.org/10.1002/humu.24088',
    reference:
      'Tavtigian SV, Harrison SM, Boucher KM, Biesecker LG. Fitting a naturally scaled point system to the ACMG/AMP variant classification guidelines. Hum Mutat. 2020;41(10):1734–1737.',
    doi: '10.1002/humu.24088',
  },
  {
    name: 'ClinGen SVI による PP3/BP4 の較正',
    use: 'in silico 予測スコアから強度を決める閾値',
    url: 'https://doi.org/10.1016/j.ajhg.2022.10.013',
    reference:
      'Pejaver V, Byrne AB, Feng BJ, et al. Calibration of computational tools for missense variant pathogenicity classification and ClinGen recommendations for PP3/BP4 criteria. Am J Hum Genet. 2022;109(12):2163–2177.',
    doi: '10.1016/j.ajhg.2022.10.013',
  },
]

export const CITATION_NOTE =
  '本アプリは ClinGen の公開リソースと上記ガイドラインに基づいて実装した非公式のツールであり、ClinGen が作成・承認したものではありません。' +
  '解析ごとに参照した各データソースの取得日時と版は、結果画面の「データソースと取得時刻」に記録されます。'

export const doiUrl = (doi: string) => `https://doi.org/${doi}`
