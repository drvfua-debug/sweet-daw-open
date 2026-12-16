---
name: daw-code
description: DAW のコード変更や音量解析の回帰検証に使う。変更範囲から必要な確認を選ぶ。
---

# sweet-daw-open

1. `git status --short` で既存の編集を把握し、対象ファイルとその利用箇所を追う。
2. 音声経路を変えたら、変更前後に同じ合成入力（無音・ピーク付近の正弦波・固定シードの高域ノイズ）を使う。解析値と書き出した WAV の尺・チャンネル・LUFS・ピークを既存の許容差で比較し、各チャンネルの非有限サンプルや意図しないクリップを調べる。無音の LUFS 未算出とピークの `-Infinity` は区別する。
3. ルートで `python3 .agents/skills/daw-code/scripts/check.py` を実行。差分と構成の検査結果を、実動作の検証とは分けて扱う。
4. package.json の engines・packageManager とロックファイルを確認。依存がない場合は完全なチェックアウトで `npm ci`。既存の作業環境を再初期化しない。
5. 対象テストの例は `npm test -- src/audio/analysis/LoudnessAnalyzer.test.ts`。関連ファイルに置き換えて再実行する。ミックス・マスタリング関連は `npm run aimix:selftest`、共有型は `npm run typecheck`、広い変更は `npm run test` も実行する。音質に言及する場合は測定結果と音量を揃えた試聴の所見を分け、未試聴なら明記する。

上記のテスト例は依存導入後に `python3 .agents/skills/daw-code/scripts/check.py --focused` でも実行できる。対象外の修正では該当するテストを直接選ぶ。
