---
name: daw-code
description: DAW のコード変更や音量解析の回帰検証に使う。変更範囲から必要な確認を選ぶ。
---

# sweet-daw-open

1. `git status --short` で既存の編集を把握し、対象ファイルとその利用箇所を追う。
2. 音源の仕上げ依頼は sweet-daw-audio へ。コード変更は合成信号で無音とピーク近傍を比較し、解析と書き出しで音量・尺が一致するか確認。
3. ルートで `python3 .agents/skills/daw-code/scripts/check.py` を実行。差分と構成の検査結果を、実動作の検証とは分けて扱う。
4. package.json の engines・packageManager とロックファイルを確認。依存がない場合は完全なチェックアウトで `npm ci`。既存の作業環境を再初期化しない。
5. 対象テストの例は `npm test -- src/audio/analysis/LoudnessAnalyzer.test.ts`。関連ファイルに置き換えて再実行する。共有型は `npm run typecheck`、広い変更は `npm run test` で検証範囲を広げる。

上記のテスト例は依存導入後に `python3 .agents/skills/daw-code/scripts/check.py --focused` でも実行できる。対象外の修正では該当するテストを直接選ぶ。
