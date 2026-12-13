# sweet-daw-open

## Codex での作業

DAW のコード変更や音量解析の回帰検証には `daw-code` を使える。既存の差分を確認し、依頼に必要な範囲で調査・修正・検証を進める。再現できる不具合は修正前後で同じ条件を試す。
軽量チェックはルートで `python3 .agents/skills/daw-code/scripts/check.py`。変更に応じて追加の検証を選び、未実施の項目を区別する。

## 音源処理エージェント

`sweet-daw-audio` の bounded optimization を使う。Astra 専用の外部 API は不要。数値ゲートと試聴を分け、失敗候補は公開しない。開発検証は `node --test cli/agent-optimize.test.cjs` と `npm run test:cli`。原音・既存UI・既存CLI契約を保持し、公開・課金は別承認。
