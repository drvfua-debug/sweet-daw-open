---
name: sweet-daw-audio
description: Sweet DAW CLI と必要に応じて Suno Artifact Cleaner を使い、ローカルの WAV・MP3・ステム ZIP を診断、補正、ミックス、マスタリングする。配信用に仕上げる、音量だけそろえる、ヒスや金属感や歌声の刺さりを抑える、参照曲に寄せる、書き出しの LUFS とピークを調べる、補正前後を比べるときに使う。
---

# Sweet DAW で音源を仕上げる

## はじめに

1. 対象ファイル、依頼された処理、残したい音、納品形式と数値目標を確認する。ファイルが見つからない場合はパスか添付を尋ねる。既に決まっている条件は聞き直さない。判断に必要な情報だけを尋ねる。
2. `sweet-daw --version` と `sweet-daw --help` で使える版と構文を確かめ、`sweet-daw doctor` の `commands` で今回の操作が可能か確認する。インストール済み CLI がなければ、ビルド済みのチェックアウトで `node cli/dist/index.cjs` を使える。CLI 0.2.1 以降を前提とする。導入手順は CLI パッケージ直下の README.md、ソースでは cli/README.md を参照する。
3. 対象の操作に必要な依存だけを見る。`measure` と `master` は Node.js 22 以降、`analyze` と `finish` は加えて Chromium が必要。Cleaner CLI と FFmpeg・ffprobe は `check`、`denoise`、ZIP の補正オプションに必要。不足で進めないときは `BLOCKED` と不足の依存、その導入方法を伝える。導入済み依存は再インストールしない。
4. 処理の前に、入力一覧と必要な診断を取得する。診断だけの依頼はその時点で結果を返す。出力は既存ディレクトリの新しいパスへ書き出し、各候補は同じ元音源を使う。音源や作業ファイルは実行環境内で扱う。

## 依頼から操作を選ぶ

| 依頼 | コマンドと判断 |
| --- | --- |
| WAV の音量・ピーク・長さを調べる | `sweet-daw measure "./song.wav"` |
| WAV・MP3 のヒスや金属感を診断する | `sweet-daw check "./song.mp3"` |
| 曲全体のノイズを軽くする | `sweet-daw denoise "./song.mp3" --strategy conservative -o "./cleaned.wav"`。指定区間は試聴ポイントにし、処理がファイル全体にかかることを伝える。 |
| ステム ZIP の中身とミックスを診断する | `sweet-daw analyze "./stems.zip"`。`imported` の名前と役割を読む。 |
| ステムからミックスを作る | `sweet-daw finish "./stems.zip" -o "./mix.wav"`。参照曲が指定されたら `--reference "./reference.wav"`、再編集用なら `-o "./mix.swtd"` を使う。 |
| ZIP の歌声だけ補正してミックスする | 補正なしの `analyze` で対象を特定し、`finish` に `--clean-stem "02 Vocals.wav"` のように正確な `imported[].name` を渡す。複数の対象には同フラグを繰り返す。 |
| 音量とピークだけ整える | `sweet-daw master "./mix.wav" --profile level -o "./level.wav"` |
| 完成ミックスを配信用に仕上げる | `sweet-daw master "./mix.wav" -o "./master.wav"`。標準の `light` はトーン調整、軽い圧縮、ピーク保護を含む。`loud` は強い音圧が指定されたときの候補にする。 |

- 歌声の役割はファイル名からの推定。対象が一意に特定できなければ `imported` の候補名を示して対象を確認する。`--clean-stems` は全作業ステムの補正が明示されたときだけ使う。
- 補正は `--strategy conservative|balanced|more_repair` または `--preset <id>` の一方を使う。プリセットの候補は `suno-artifact-cleaner presets` で確認する。
- `master` の標準設定は −14 LUFS、−1 dBTP、24-bit。指定があれば `--target-lufs=-16`（−24〜−6）、`--ceiling=-1.5`（−6〜−1）、`--bit-depth 16|24` で反映する。既に AIMIX や Cleaner で処理した WAV はまず `measure` し、マスタリングは依頼と納品条件に必要な場合だけ追加する。
- `measure` は PCM / float WAV（900 MiB まで）を測定できる。`master` はモノまたはステレオの PCM / float WAV（8〜192 kHz、250 MiB まで）を受け付ける。MP3 のマスタリングは、利用できる FFmpeg で新しい PCM WAV にデコードしてから行う。

## 検証して渡す

1. 音声コマンドの stdout は JSON。終了コードと成果物の所在を確認する。終了コード 2 は指定の誤り、1 は処理の失敗。stderr の原因を読み、解消できる場合だけ同じ入力からやり直す。
2. 納品 WAV の値は `savedWav`、既存 WAV の値は `measure` の `savedWav` を読む。`mastering` や `rendered` の値は書き出し前の処理判断に使う。LUFS、True Peak、Sample Peak は測定ツールと推定値であることを添え、方法が同じ場合に前後差を比較する。`savedWav.status` が `silence` または `unknown` なら、算出できた値と欠測を示す。
3. マスタリングは保存 WAV の LUFS とピーク上限の目標差、`mastering.targetReport` の `passed`、`plrDb`、`minPlrDb`、および `mastering` の `limiterGainReductionDb` と警告を確認する。未達のときは理由と差を返す。調整で改善が見込める場合は、元音源から設定を変えて一度だけ別名で書き出す。厳密な納品値は指定メーターで確認する。
4. 補正前後の同一素材は `suno-artifact-cleaner compare "./before.wav" "./after.wav"` で確認できる。ステム補正の差を求められたら同じ ZIP・参照曲から補正なしの比較 WAV を書き出す。視覚比較が必要なら `suno-artifact-cleaner visualize "./after.wav" -o "./after.png"` で波形とスペクトログラムを確認する。
5. 成果物、施した処理、保存 WAV の測定値、目標差と警告を簡潔に返す。試聴できるときは音量をそろえて比較する。試聴できないときは試聴未実施と伝え、測定結果と確認するとよい時間帯を示す。
