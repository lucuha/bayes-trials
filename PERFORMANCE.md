# ベイズ最適化の計算改善（2026-12-10）

## 採用

逐次の期待改善量（EI）を対数尺度で評価します。標準化改善が小さい負の尾部は、正規分布の Mills 比を連分数で計算し、密度のアンダーフローや2つの近い項の減算で候補の順位を落とさないようにしました。この修正は、Ament et al. の「対数値を安定に求める」方針に沿ったブラウザ用の実装です。論文のライブラリーや一括・モンテカルロ版を移植したものではありません。

ガウス過程予測の共分散・前進代入の配列をモデル内部で再利用し、刻みがない条件の候補では余計な配列を作りません。モデル、観測ノイズの設定、利用者の除外ルール、刻み幅、再提案抑止、JSON、予測の平均・標準偏差の意味、PCA表示は変えていません。

## 一次資料と採用判断

- [Ament et al., Unexpected Improvements to Expected Improvement for Bayesian Optimization](https://proceedings.neurips.cc/paper/2023/hash/419f72cbd568ad62183f8132a3605a2a-Abstract-Conference.html)（NeurIPS 2023）。小さいEIが計算機上でゼロになる問題と安定な解析的LogEIを扱います。本実装では、逐次スカラーの場合に適用しました。
- [Bayesian Optimization for Mixed-Variable Problems in the Natural Sciences](https://arxiv.org/abs/2604.07416)（2026-04-08、プレプリント）。混合変数・異なる刻み・実験データで評価し、再サンプリングや局所停滞も比較しています。こちらのツールは少数試行・固定の禁止組合せを優先し、連続緩和や勾配最適化を移植せず、現行の厳密な候補制約を保持しました。
- [Pion & Vazquez, Goal-Oriented Lower-Tail Calibration of Gaussian Processes for Bayesian Optimization](https://proceedings.mlr.press/v306/pion26a.html)（ICML、2026-07-06〜11；[初稿](https://arxiv.org/abs/2605.20145) 2026-05-19）。無ノイズを前提にした較正方法で、実測にばらつきがある本ツールの既定には入れていません。
- [Tang et al., Isotropic Gaussian Processes Improve Vanilla Bayesian Optimization in High Dimensions](https://arxiv.org/abs/2610.05780)（2026-10-05、プレプリント）。限られたデータから変数別の相関長を推定する弱点を示します。現行の共有相関長を維持しました。論文の高次元での結果を本アプリの改善幅には用いていません。
- [Wang et al., TIPBO: TabPFN-Informed Priors for High-Dimensional Bayesian Optimization](https://arxiv.org/abs/2612.14220)（2026-12-09、プレプリント）。既知最適点が原点・対角線近くに偏る比較の問題を指摘しています。試験関数の最適点をずらし初期点を複数に変える設計を取り入れましたが、学習済みモデル本体は配布・実行しません。

## 比較の再現

現行mainの直前版（GP部はコミット fa4b174 とUI版65d5352で同一）を比較元としました。以下をリポジトリのルートで実行します。

    node --test tests/optimizer.test.cjs
    mkdir -p /tmp/bayes-koji-baseline
    git show fa4b174:optimizer.js > /tmp/bayes-koji-baseline/optimizer.js
    BASELINE=/tmp/bayes-koji-baseline/optimizer.js SEEDS=16 SEED_OFFSET=200 BUDGET=24 node benchmarks/benchmark.cjs
    BASELINE=/tmp/bayes-koji-baseline/optimizer.js node benchmarks/high-load.cjs

2〜6変数の8種の合成問題（移動した滑らかな関数、細い谷、多峰、観測ノイズ、離散のみ、混合、禁止領域、無関係な変数）に各16組の未使用初期条件を用いました。各ペアは同じ最初の4測定、同じノイズ系列、同じ最大24測定を使い、最小化／最大化の符号も切り替えます。逐次予測の選択後、比較用の真値から単純リグレットとその予算内平均（regret AUC）を算出。128キャンペーン、2,560件の候補が一致し、制約違反・重複・候補なしへの退行はありませんでした。平均／最終regretは全て同じでした。二重精度の裾で、旧版の順位が逆転する個別ケースは独立に再現して修正を検証しています。

Node 24・Xeonの同一実行環境で交互に測定した候補1件あたりの時間は、中央値 **4.31→3.45 ms**、95パーセンタイル **15.08→11.57 ms**。10条件・120実測点で最大規模を模した別試験では、同一提案・同一予測のまま中央値 **52.10→47.19 ms**、90パーセンタイル **65.12→51.82 ms**（各10計測、各4回ウォームアップ除外）。スマートフォン実測ではありません。実験の回数自体が減ることや、未知の目的で精度が上がることをこの比較からは主張しません。

大域候補の後に局所探索を行う試作は混合条件・無関係変数のある関数で改善しましたが、多峰性で最終regretが悪化しました。カテゴリと数値の距離を別に学習する案や、ノイズに応じて改善余裕を大きくする案も別の問題で悪化したため、自動設定には加えていません。
