# Sweet DAW CLI

エージェントに音源を渡して「ノイズを抑えて」「配信用に仕上げて」のように頼めます。用途別の日本語ガイドは `sweet-daw guide` で表示できます。

The CLI uses Sweet DAW for stem mixing and WAV mastering, and Suno Artifact Cleaner for noise repair and quality checks. ZIP workflows use local headless Chromium.

## Install from source

Use Node.js 22 or later. From the repository root, build and install the CLI.

```sh
npm ci
npx playwright-core install chromium
npm run pack:cli
npm install -g ./sweet-daw-cli-0.2.0.tgz
sweet-daw --version
```

To use an installed Chrome or Chromium binary, set `SWEET_DAW_CHROMIUM` to its executable path. To run directly from the checkout, use `npm run build:cli` and replace `sweet-daw` with `node cli/dist/index.cjs`.

## Commands

| Command | Result |
| --- | --- |
| `sweet-daw guide` | Japanese workflow guide for people and agents |
| `sweet-daw check <wav-or-mp3>` | Audio measurements and the Cleaner's master check |
| `sweet-daw denoise <wav-or-mp3> -o cleaned.wav` | Artifact Cleaner repair, including before/after analysis |
| `sweet-daw master <mix.wav> -o master.wav` | Sweet DAW mastering report and PCM WAV at the input sample rate |
| `sweet-daw analyze <stems.zip>` | Mix Doctor diagnostics, recommended mix plan, and measurements from the first 60 seconds of the rendered mix |
| `sweet-daw finish <stems.zip> -o <mix.wav>` | One-Tap AIMIX decisions and a rendered stereo WAV at 48 kHz |
| `sweet-daw finish <stems.zip> -o <project.swtd>` | One-Tap AIMIX decisions and a portable project with stems and editable mix settings |

Use time-aligned WAV or MP3 stems, with up to 12 audio entries in a ZIP. Nested folders are supported. Track roles are inferred from filenames such as `Vocals.wav` and `02 Bass.wav`. Other codecs supported by the browser importer depend on the Chromium build. Limits are 250 MiB per input audio file and 900 MiB total. Output paths must be new and their parent directories must already exist on a filesystem that supports hard links.

Pass `--reference "./reference.wav"` to use a mix as the AIMIX target. A ZIP entry named `Reference.wav` can also supply the reference. AIMIX uses a reference for analysis and excludes its track from the WAV render. Open a `.swtd` export in Sweet DAW to review or edit the result.

Each audio command writes one JSON object to stdout with `schemaVersion: 1`, the command and its results. The WAV report includes measurements of the render before WAV encoding. Failures print a diagnostic to stderr and use exit code `2` for usage or `1` for processing.

## Use with Suno Artifact Cleaner

Install the Cleaner CLI and put `ffmpeg`, `ffprobe`, and `suno-artifact-cleaner` on PATH. You can also set `SWEET_DAW_ARTIFACT_CLEANER` to a Cleaner executable or the path to its built `cli/dist/cli/index.js`. [Suno Artifact Cleaner installation](https://github.com/drvfua-debug/suno-artifact-cleaner-oss/tree/main/cli)

```sh
sweet-daw analyze "./stems.zip" > diagnosis.json
sweet-daw finish "./stems.zip" --clean-stems -o "./mix.wav" > aimix.json
suno-artifact-cleaner check "./mix.wav" > master-check.json
suno-artifact-cleaner visualize "./mix.wav" -o "./mix.png"
```

`--clean-stems` applies the Cleaner's conservative strategy to each WAV or MP3 work stem and passes temporary 24-bit WAVs into Sweet DAW. The JSON report includes the Cleaner's comparison for each repaired stem. Both ZIP commands accept this flag. Use repeatable `--clean-stem "Vocals.wav"` to select work stems by exact imported filename. For denoise or selected stem repair, choose automatic strength with `--strategy conservative|balanced|more_repair` or a named Cleaner preset with `--preset <id>`. A project exported with the flag embeds the repaired stems. The source ZIP remains intact and the workflow runs locally.

## Mastering and agent setup

`master` accepts mono or stereo PCM/float WAV up to 250 MiB at 8–192 kHz. Its default light profile targets −14 LUFS and −1 dBTP, with 24-bit output. Use `--profile level` for loudness and peak control or `--profile loud` for stronger compression and limiting. For explicit delivery targets use, for example, `--target-lufs=-16 --ceiling=-1.5 --bit-depth 24`. The JSON records the requested and measured results. Check the saved audio with `sweet-daw check master.wav`.

Codex can discover the audio workflow in this checkout under `.agents/skills/sweet-daw-audio/SKILL.md`. With the installed CLI, agents can read the same instructions with `sweet-daw guide`. The package also includes the installable skill at `dist/SKILL.md`.
