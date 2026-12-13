# Sweet DAW CLI

音源を渡して「音量だけ整えて」「この ZIP の歌声の刺さりを抑えてミックスして」のように頼めます。用途別の日本語ガイドは `sweet-daw guide` で表示できます。

Sweet DAW mixes stem ZIPs, masters WAVs, and measures saved WAVs locally. Its optional Suno Artifact Cleaner integration diagnoses and repairs artifacts in WAV or MP3 files.

## Install

Use Node.js 22 or later. To build the package, run the first two commands from the Sweet DAW repository root. If you already have the tarball, start with the install command.

```sh
npm ci
npm run pack:cli
npm install -g ./sweet-daw-cli-0.2.4.tgz
sweet-daw --version
sweet-daw doctor
```

For stem ZIPs, install the Chromium build used by this CLI or set `SWEET_DAW_CHROMIUM` to an installed Chrome or Chromium executable.

```sh
npx playwright-core@1.65.2 install chromium
sweet-daw doctor
```

`doctor` verifies that Chromium can actually launch with its sandbox enabled. System libraries and sandbox support are required. On Ubuntu systems that restrict the Playwright browser’s user namespaces, use an installed Chrome or Chromium build allowed by the system’s sandbox policy. For example, with Chrome installed at `/opt/google/chrome/chrome`, run `SWEET_DAW_CHROMIUM=/opt/google/chrome/chrome sweet-daw doctor` and export that variable for subsequent commands.

For source runs, use `npm run build:cli` and replace `sweet-daw` with `node cli/dist/index.cjs`.

## Commands

| Command | Result | Extra dependencies |
| --- | --- | --- |
| `sweet-daw guide` | Japanese workflow guide | |
| `sweet-daw doctor` | Local dependency and command availability report | |
| `sweet-daw measure <audio.wav>` | Estimated loudness and peak measurements of an existing WAV | |
| `sweet-daw master <mix.wav> -o master.wav` | Mastering report and PCM WAV at the input sample rate | |
| `sweet-daw analyze <stems.zip>` | Imported names and roles, Mix Doctor plan, and measurements from up to the first 60 seconds of the rendered mix | Chromium |
| `sweet-daw finish <stems.zip> -o mix.wav` | One-Tap AIMIX report and a rendered stereo WAV | Chromium |
| `sweet-daw finish <stems.zip> -o project.swtd` | One-Tap AIMIX report and an editable Sweet DAW project with stems | Chromium |
| `sweet-daw check <wav-or-mp3>` | Cleaner audio analysis and master check | Cleaner, FFmpeg, ffprobe |
| `sweet-daw denoise <wav-or-mp3> -o cleaned.wav` | Cleaner repair and before/after analysis, plus saved WAV measurements | Cleaner, FFmpeg, ffprobe |

`doctor` checks the local environment without installing software. Use the booleans in `commands` for preflight, and read `dependencies` for detail. `analyzeWithCleaner` and `finishWithCleaner` cover ZIP operations that use stem repair. `doctor` returns exit code 0 when it completes, including when an optional dependency is unavailable.

## Use from an agent

In a Sweet DAW checkout, the repo skill is under `.agents/skills/sweet-daw-audio/`. The CLI package includes the complete skill directory at `dist/skills/sweet-daw-audio/`. To make it discoverable in a different Codex repository, copy that entire `sweet-daw-audio` directory under the target repository’s `.agents/skills/`. Any agent with shell access can also run `sweet-daw guide`.

> 「この音源の音色はそのままで、配信用に音量だけ整えて。保存した WAV の LUFS と True Peak、目標値との差も教えて。」

```sh
sweet-daw measure "./mix.wav" > input-measurement.json
sweet-daw master "./mix.wav" --profile level --target-lufs=-16 --ceiling=-1.5 \
  --bit-depth 24 -o "./level.wav" > mastering.json
sweet-daw measure "./level.wav" > output-measurement.json
```

`measure` accepts PCM/float WAV up to 900 MiB. `master` accepts mono or stereo PCM/float WAV, 8–192 kHz, up to 250 MiB. The default `light` profile applies tone shaping, light compression, and peak protection. `level` applies loudness and peak control. `loud` uses stronger dynamics processing. The defaults are −14 LUFS, −1 dBTP, and 24-bit PCM. The available ranges are −24 to −6 LUFS, −6 to −1 dBTP, and 16- or 24-bit PCM. Use the requested profile and delivery settings.

## Optional Suno MCP workflow

An agent with an authorized Suno MCP connection and a permitted local file handoff can look up the user's completed song, request its WAV download, and run Sweet DAW locally. The agent must stop for approval before confirming a download that consumes a credit. Use MP3 only when allowed by the request and the available download format; preserve the source, and do not re-upload it. The CLI does not implement Suno authentication, a network downloader, or an unofficial API. Stem download is not available in the currently verified MCP tool set; provide a local stem ZIP or use the Google Drive handoff below. The source skill also works with CLI 0.2.1. A returned URL alone is not proof that the host can save the audio.

See the [agent skill](../.agents/skills/sweet-daw-audio/SKILL.md) or `sweet-daw guide` in the next CLI build. The local processing path is regression-tested using synthetic files; live Suno file transfer depends on the host and account and is not covered by the offline test suite.

## Optional Google Drive handoff (large stems)

If chat attachments are too large, give an authorized agent the Drive link to your ZIP (or a WAV/MP3 file), and optionally a private destination folder link. No Suno account or Suno MCP is needed. The agent uses the host's authenticated Drive connector to read metadata, check size and permissions, and transfer the **actual binary file** into a private local workspace. The CLI receives a local path, never a Drive URL, token, or inline base64. The CLI itself remains offline and credential-free.

- Limits: ZIP archive at most 900 MiB; up to 12 supported audio entries (including an in-archive reference); at most 250 MiB per audio input and 900 MiB total uncompressed audio including any external reference. Repaired input sizes, decoder limits, available temporary disk and RAM, and the host's transfer limits also apply. These are bounds, not a guarantee of available capacity. Never silently split, omit, or transcode stems to fit.
- Use `sweet-daw doctor`, then `analyze` to identify actual stem names before `finish` with any requested selective repair. Run `measure` on the rendered WAV. Master only as requested or required by the delivery conditions.
- When Drive delivery is requested, upload validated new outputs to the specified or previously approved private folder, preserving existing files and sharing settings. Return the real file links and verify bytes and SHA-256 (read back the file when possible). If the host cannot transfer actual files or verify an output, report that stage as blocked/partial. Do not publish private audio, IDs or credentials in public repository records.

Example request: 「この Google Drive のステム ZIP のボーカルだけ補正してミックスし、指定フォルダに完成 WAV と測定結果を保存して。」

The [agent skill](../.agents/skills/sweet-daw-audio/SKILL.md) describes the full connector handoff and verification workflow. No Google SDK or new paid service is required by Sweet DAW.

## Mix a stem ZIP

```sh
sweet-daw analyze "./stems.zip" > diagnosis.json
sweet-daw finish "./stems.zip" --reference "./reference.wav" -o "./mix.wav" > aimix.json
```

Use time-aligned WAV or MP3 stems, with up to 12 audio entries in a ZIP. Nested folders are supported. Track roles are inferred from filenames such as `Vocals.wav` and `02 Bass.wav`. Other codecs depend on the Chromium build. Limits are 250 MiB per input audio file and 900 MiB total. Supply one reference, either an entry named like `Reference.wav` or an external file via `--reference`. AIMIX uses the reference as an analysis target during mixing and excludes its track from the WAV render. Open a `.swtd` export in Sweet DAW to review or edit the result.

## Add optional Cleaner repair

Obtain a Suno Artifact Cleaner CLI package you have access to, or build it from an authorized checkout. Put `ffmpeg`, `ffprobe`, and `suno-artifact-cleaner` on PATH. If using a locally built Cleaner, set `SWEET_DAW_ARTIFACT_CLEANER` to its executable or the absolute path to its built `cli/dist/cli/index.js`. Invoke a custom executable directly for the `suno-artifact-cleaner` examples, or use `node /absolute/path/to/cli/dist/cli/index.js` for a built JavaScript entry point. Run `sweet-daw doctor` after setup.

```sh
sweet-daw check "./song.mp3" > diagnosis.json
sweet-daw denoise "./song.mp3" --strategy conservative -o "./cleaned.wav" > repair.json
suno-artifact-cleaner compare "./song.mp3" "./cleaned.wav" > comparison.json
suno-artifact-cleaner visualize "./cleaned.wav" -o "./cleaned.png"
```

To repair a specific work stem, run `sweet-daw analyze "./stems.zip"` and read `imported` for the exact filename. For example, if `02 Vocals.wav` appears exactly once as a work stem:

```sh
sweet-daw finish "./stems.zip" --clean-stem "02 Vocals.wav" -o "./vocal-mix.wav" > aimix.json
```

Repeat `--clean-stem` for multiple distinct targets. Use `--clean-stems` when repair is requested for every work stem. Both ZIP commands accept these options. They require a Cleaner build whose help lists `--stem-mode`. Cleaner uses stem mode to write a temporary 24-bit WAV with artifact repair and with tone enhancement, mastering, limiting, and the export tail fade disabled. Standalone `denoise` uses Cleaner's standard repair settings. A `.swtd` export embeds repaired stems. The source ZIP remains intact. Use a single repair strategy (`conservative`, `balanced`, or `more_repair`) or a named `--preset <id>` from `suno-artifact-cleaner presets`. Sweet DAW defaults to `conservative`.

## Reports and output files

- Audio commands and `doctor` write one JSON object with `schemaVersion: 1` and `command`. Usage errors exit with code 2, processing errors with code 1. Both write a diagnostic to stderr and leave stdout empty.
- `savedWav` describes the encoded WAV in `measure`, `master`, `denoise`, and WAV `finish` results. It includes format, duration, clipping ratio, and estimated integrated LUFS, sample peak, and True Peak. It indicates the measurement method and status (`measured`, `silence`, or `unknown`). Unavailable level values are `null`. `mastering` and `rendered` still contain processing metrics taken before encoding. `artifactCleaner` contains the Cleaner’s own report or per-stem comparisons.
- Use the saved-WAV measurements when reporting the output and its difference from delivery targets. Compare measurements made by the same method. Check any requested delivery tolerance with the specified meter. A completed render can include mastering warnings or miss its loudness target.
- Choose new output paths in existing directories on a filesystem that supports hard links. The CLI preserves original audio and existing outputs.

## Bounded agent optimization (Astra, Codex and other shell-capable agents)

From a source build containing this feature, check `sweet-daw optimize --help` (published older packages do not have this command).

```sh
sweet-daw doctor
sweet-daw optimize ./mix.wav -o ./verified-master.wav --target-lufs=-14 --ceiling=-1 > optimization.json
sweet-daw optimize ./stems.zip -o ./verified-master.wav --profiles level,light > optimization.json
```

- WAV: use the original WAV as the common baseline. ZIP: one Mix Doctor preview (rendered mix limited to 60 seconds), one AIMIX render, and independent measurement of the full rendered WAV. ZIP-only `--reference` and repeatable `--clean-stem <exact-name>` are optional; the reference is never repaired or mixed. Repair is conservative and must be requested; separate WAV repair remains `check` / `denoise`.
- Default: two profiles (`level,light`). Specify `--profiles level` for volume-only work; `loud` is never implicit. Same requested loudness, ceiling and PCM bit depth (default 24) for all candidates. One extra render is permitted only for a peak-only failure, using a 0.25 dB tighter internal ceiling. No target relaxation, no cumulative processing, no paid API or model calls.
- Hard gates: measurable saved WAV; unchanged sample rate, channels and frame count; expected bit depth; no clipped samples or sample peak at/above 0 dBFS; True Peak at/below the requested ceiling; loudness within 0.75 LU; limiter GR at most 3 dB; PLR loss at most 3 dB and engine minimum PLR satisfied; engine target report passed. An explicitly failed AIMIX vocal-clarity gate also stops the workflow. Measurements are approximate, not a guarantee of listening quality or broadcast compliance.
- Among passing candidates, rank by lowest limiter reduction, lowest PLR loss, fewest warnings, then closest loudness; the original order breaks ties. This is a conservative numeric selection, not an aesthetic score. Review the warnings and level-matched audio separately.
- Original input/reference and selected output are hashed. Each candidate is independently measured from disk. Only the winning WAV is published with the existing exclusive-output path; the temporary mix and other candidates are deleted. On gate rejection, no output is published. Local staging requires free disk, and the common mastering input must be at most 250 MiB. Sequential rendering bounds RAM; no unbounded retries.
- JSON uses `schemaVersion: 1`, `command: "optimize"`, `status`, `requested`, `source`, `baseline`, `candidates[].quality.reasons`, and, on success, `winner`, `savedWav`, `outputIdentity`. ZIP additionally exposes `diagnosis`, `stemReviewTasks` (score and available feature report per work stem, excluding the reference), and `mix`. Use these independent records for parallel read-only agent review if the host already supports it; this command never spawns model agents. DSP rendering remains sequential. Listening is always `NOT_EXECUTED`.
- Exit 0: `COMPLETE`, verified file. A numeric gate rejection returns exit 1 and a structured `FAILED` report (e.g. `NO_SAFE_CANDIDATE`, `UNMEASURABLE_SOURCE`, `MIX_GUARD`), unlike the other audio commands' ordinary error contract. Other processing failures return exit 1 and stderr; usage errors return exit 2. Never report a failed or unverified file as deliverable. If final hash verification fails, inspect the new output before using it. Do not retry by lowering the user's target or bypassing the gates.

## Hybrid agent lab (development builds)

`optimize` is Standard. `sweet-daw lab --help` exposes Expert (bounded JSON recipe), Research (externally rendered final WAV), and Learning (reviewed proposal). `doctor` reports `labExpert`, `labResearch`, and `labLearn`; local FFmpeg is optional for the ordinary CLI and required for the lab. [Workflow, schemas, gates and limitations](../docs/AGENT_AUDIO_LAB.md). A passing numeric comparison returns `REVIEW_REQUIRED`, not an aesthetic-quality certification or automatic adoption.
