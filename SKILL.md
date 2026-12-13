---
name: sweet-daw-codex-skill
description: Repository engineering guidance for Sweet DAW browser audio, project persistence and CLI changes. For processing a song rather than editing code, use sweet-daw-audio.
---

# Sweet DAW contributor guide

Start from the requested outcome and the affected code path. Use a focused work branch from `main`, check the base and working tree, and preserve unrelated edits. Choose your own implementation and focused tests. No model, planning template, external account or skill chain is required.

| Task | Start here | What to verify |
| --- | --- | --- |
| CLI or agent workflow | `cli/index.ts`, [CLI README](cli/README.md) | Help, doctor, JSON, exit codes and source preservation. Edit the [source guide](.agents/skills/sweet-daw-audio/SKILL.md), not generated dist files. |
| Browser or touch UI | `src/ui/` | iPhone Safari/PWA touch, AudioContext lifecycle, decode/export limitations and memory/CPU during long renders. |
| Project or edit state | `src/daw/` | Reversible edits, recovery, older public JSON and .swtd restore. Prefer optional metadata; schema changes need a migration plan and compatibility review. |
| DSP or mix decisions | `src/audio/`, `src/daw/` | Finite output, safe levels, bounded and explainable changes. See audio checks below. |

## Keep local work local

- Preserve source audio. Keep credentials, .env files, private audio, backups and build archives out of commits. Use synthetic or redistributable test fixtures.
- Document and obtain security review before introducing remote processing, uploads, service credentials or audio analytics. Keep the core usable without AI services.
- Prefer browser-native Web Audio and project-owned DSP. Require explicit license and provenance review for GPL/AGPL code, samples, IRs, model weights, native binaries, WASM DSP (including ffmpeg/Rubber Band) and code of unclear origin.

## Audio checks when the signal path changes

- Keep realtime and export rules aligned. Document and test intentional offline differences. Register plug-ins explicitly with safe defaults and bypass.
- Check track masking and peak causes before boosting air or limiting the master. Compare at matched levels; listen for harsh consonants, brittle highs, weak transients, muddy lows, pumping, stereo instability and render artifacts. Do not infer quality from loudness.
- Keep references out of normal playback/export. Protect center-critical vocals, kick, bass and mono compatibility. Prefer bounded pan/width/depth over hidden duplicates or doubling.

## Before submission

Run focused checks while iterating. Follow [CONTRIBUTING.md](CONTRIBUTING.md) for submission: `npm run typecheck`, `npm run test`, `npm run build`. Include `npm run test:cli` for CLI/guide changes (sandboxed Chromium for ZIP tests), `npm run aimix:selftest` for AIMIX/reference/spatial/mastering and `npm run audio:golden` when redistributable fixtures are configured.

Report the change, evidence and remaining risks. Distinguish measurements, listening and device checks; identify anything not run. AI-assisted work has the same review and provenance requirements as any contribution.
