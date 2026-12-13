# sweet-daw-open

## Codex での作業

DAW のコード変更や音量解析の回帰検証には `daw-code` を使える。既存の差分を確認し、依頼に必要な範囲で調査・修正・検証を進める。再現できる不具合は修正前後で同じ条件を試す。
軽量チェックはルートで `python3 .agents/skills/daw-code/scripts/check.py`。変更に応じて追加の検証を選び、未実施の項目を区別する。

## 音源処理エージェント

`sweet-daw-audio` の bounded optimization を使う。Astra 専用の外部 API は不要。数値ゲートと試聴を分け、失敗候補は公開しない。開発検証は `node --test cli/agent-optimize-tests.cjs cli/agent-lab-tests.cjs` と `npm run test:cli`。原音・既存UI・既存CLI契約を保持し、公開・課金は別承認。

## Hybrid audio lab

標準は optimize。楽曲固有の処理は lab expert の検証済み数値レシピを使い、未知のDSPは許可された外部実行環境で開発して lab research に完成WAVと来歴を渡す。任意スクリプトをCLIに実行させない。lab learn は試聴承認に基づく提案のみ。公開repoには私的な音源・実験レポート・資産IDをcommitしない。詳細: docs/AGENT_AUDIO_LAB.md。
