---
name: sweet-daw-audio
description: Sweet DAW と Suno Artifact Cleaner でローカル音源を診断・補正・ミックス・マスタリングする。stem ZIP や WAV/MP3 を渡され、ノイズ低減、参照ミックス、配信用書き出し、音量調整、比較を頼まれたときに使う。
---

# 音源を渡すとき

エージェントにファイルと希望を一言伝えてください。「この曲のサビでシャリシャリする音を軽くして」「この ZIP の歌声だけ補正してミックスして」「音色は好きなので配信用に音量だけ整えて」のように頼めます。気になる位置や残したい音があれば添えてください。

| やりたいこと | 入力 | 最初に使うコマンド |
| --- | --- | --- |
| 気になる箇所や音量を調べる | WAV・MP3 | `sweet-daw check song.wav` |
| 曲全体のヒスや金属感を軽減する | WAV・MP3 | `sweet-daw denoise song.mp3 -o cleaned.wav` |
| stem ごとの役割やミックスの問題を調べる | ZIP | `sweet-daw analyze stems.zip` |
| 歌声だけ補正してミックスする | ZIP | `sweet-daw finish stems.zip --clean-stem "Vocals.wav" -o mix.wav` |
| ミックス済みの曲を配信用に整える | WAV | `sweet-daw master mix.wav -o master.wav` |
| 音量とピークだけ整える | WAV | `sweet-daw master mix.wav --profile level -o level.wav` |

## エージェントの進め方

1. 入力の種類、希望する仕上がり、残したい音、指定された納品条件を読み取る。「状態を教えて」なら診断結果を返して終了する。依頼が漠然としている場合はまず診断し、仕上がりの選択で結果が大きく変わる場合だけ好みをひとつ聞く。
2. WAV・MP3 の診断は Cleaner の解析を呼ぶ `sweet-daw check` を使う。ヒス、金属感、歯擦音、時間ごとの変化を読み、依頼された症状と照らし合わせる。軽減は `denoise` の conservative から始める。特定の区間が気になる場合はその区間を試聴ポイントとして返す。補正はファイル全体にかかる。
3. ZIP は `analyze` の `imported` で正確なファイル名を確認する。気になる stem が分かる場合は `--clean-stem` を必要な回数だけ指定する。全 stem の補正を希望する場合は `--clean-stems`、ミックスだけなら `finish` を使う。参照曲がある場合は `--reference ref.wav`、再編集する場合は出力を `.swtd` にする。
4. 完成ミックスの仕上げには `master` を使う。標準の light はトーン調整、軽い圧縮、ピーク保護を含む。音量優先で質感を保つなら level、強い音圧を求められた場合は loud を候補にする。既に AIMIX や Cleaner で仕上げた音源には先に `check` を使い、目標と測定値を見て追加のマスタリングを決める。
5. 処理後は書き出したファイルを `check` し、元音源と完成音源が対応する場合は `suno-artifact-cleaner compare before.wav after.wav` で差を確認する。ZIP の処理差を比較したいときは、同条件で補正なしの WAV も書き出す。依頼された症状の変化、音量・ピーク、警告や目標未達、聴き比べる箇所を短く伝え、成果物を渡す。指標と試聴の感想は区別する。

## 詳細指定

- 補正の強さは `--strategy conservative|balanced|more_repair`。部位や症状に応じて `suno-artifact-cleaner presets` で現在の候補を取得し、`--preset de-harsh-vocal` などの ID を指定できる。strategy と preset はどちらかひとつを使う。
- 例として、参照曲に合わせてボーカルの刺さりだけを処理し、再編集可能なプロジェクトを作るには `sweet-daw finish stems.zip --reference ref.wav --clean-stem "02 Vocals.wav" --preset de-harsh-vocal -o vocal-edit.swtd`。
- マスタリングは `--profile level|light|loud`、目標音量は `--target-lufs=-16`（−24〜−6）、True Peak 上限は `--ceiling=-1.5`（−6〜−1）、出力は `--bit-depth 16|24`。指定値は依頼の値を優先する。標準は light、−14 LUFS、−1 dBTP、24-bit。JSON の targetReport、limiterGainReductionDb、warnings と保存後の測定値を確認する。targetReport.passed が false の場合は、目標音量との差に加え、plrDb と minPlrDb（ピークと平均音量の差）も見る。Sweet DAW と Cleaner の LUFS は各ツールの推定値なので、納品条件が厳密なら指定されたメーターで最終値を確認する。
- 段階ごとに新しいファイル名を使い、JSON は標準出力から保存できる。周波数分布と波形を確認するには `suno-artifact-cleaner visualize master.wav -o master.png` を使う。

## 動作環境

Sweet DAW CLI は Node.js 22 以降で動く。ZIP 処理には Chromium が必要。マスタリングはモノまたはステレオの PCM / float WAV（8〜192 kHz、250 MiB まで）に対応する。MP3 をマスタリングする場合は FFmpeg で WAV にデコードしてから渡す。

診断とノイズ補正には Suno Artifact Cleaner CLI と FFmpeg / ffprobe を使う。Cleaner をソースからビルドした場合は SWEET_DAW_ARTIFACT_CLEANER に cli/dist/cli/index.js の絶対パスを設定できる。詳しい導入手順は同梱の README.md にある。
