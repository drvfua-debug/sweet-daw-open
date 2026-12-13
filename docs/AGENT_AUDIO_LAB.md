
# Sweet DAW Hybrid Agent Audio Lab (v1)

Development feature; not a claim that the published CLI package includes this code.

## Intent and modes

| Mode | Entry | Who chooses the DSP? |
| --- | --- | --- |
| Standard | sweet-daw optimize | Existing local DSP, bounded profiles and output gates |
| Expert | sweet-daw lab expert | Agent proposes a validated numeric recipe; local FFmpeg applies it, then Standard mastering |
| Research | sweet-daw lab research | Agent develops and runs an original method in an authorized external workspace; the lab accepts only the rendered WAV and declared provenance |
| Learning | sweet-daw lab learn | Reviewer selects the candidate on multiple sources; the lab creates a reusable recipe proposal or a research port request |

No model API, automatic model calls, packages, remote processing, or new paid service. The CLI never evaluates user-provided code, arbitrary FFmpeg filter strings, shell commands or URLs. FFmpeg is an optional host executable, not bundled or redistributed. Existing DAW UI, project schema, CLI contracts and standard engine are unchanged except additive commands and doctor keys. Requires Node 22 and FFmpeg for the lab. Tests with real FFmpeg use ffprobe as well.

## 1. Standard and the common input

Run doctor and lab --help. Standard handles WAV or stem ZIP, optional explicitly requested Cleaner repairs and reference, and bounded mastering. For hybrid experiments on a ZIP, first run analyze and finish to create a common mix WAV; keep all stems and original unchanged. Expert/Research v1 compare complete mono/stereo WAVs, not stem arrangements. Agent-written scripts may operate on stems separately only in an already authorized workspace; do not assert that the lab validates stem-by-stem changes.

Use the same input and target for the Standard control and the alternative method. For volume-only requests use --profiles level and avoid extra EQ. Loud is opt-in only. The lab defaults to -14 LUFS, -1 dBTP, level/light and 24-bit output. These are project defaults, **not** a broadcast or platform standard. Inputs/common intermediate/outputs are capped at 250 MiB each. Resource availability is not guaranteed. On missing tools, transfer, capacity, or any failed gate, stop instead of silently omitting processing or relaxing the target.

## 2. Expert mode

The agent identifies a concrete problem, writes a recipe.json in the private workspace, and invokes:

```sh
sweet-daw lab expert source.wav --recipe recipe.json --out exp-expert --target-lufs=-18 --ceiling=-1 --profiles level
```

Example (illustrative, not a universal mastering preset):
```json
{
  "schemaVersion": 1,
  "steps": [
    {"type":"highpass","hz":25},
    {"type":"eq","hz":3000,"q":1.4,"db":-1},
    {"type":"gain","db":-0.5}
  ]
}
```

Allow-list: gain -6..+3 dB; highpass 15..120 Hz; lowpass 6000..20000 Hz; peaking EQ 30..18000 Hz, Q 0.3..8, gain -6..+3 dB. 1–6 steps; sum of positive requested gain <=6 dB; every frequency below 48% of input sample rate. Exact field names and finite numeric values only. The user cannot provide filter expressions. Ordered processing is applied to the original, never to a previously mastered candidate; float intermediate is checked for matching structure and peak/clipping before mastering. Recipe choices are bounded experiments, not a promise of audio improvement.

## 3. Research mode

Astra or another shell-capable agent can develop a new denoiser, transient processor or other DSP using its already allowed local tools, then produce a **finished** 24-bit PCM WAV from the common source, matching sample rate, number of channels and sample count. Source remains untouched. The lab does not install packages, execute experimental code, infer approvals, or re-master the external candidate. Keep code, dependency/tool versions, parameters and reproduction steps privately. Example invocation:

```sh
sweet-daw lab research source.wav --candidate external-final.wav --provenance provenance.json --out exp-research --target-lufs=-18 --ceiling=-1 --profiles level
```

Provenance schema (replace each placeholder with the actual 64-character lowercase SHA-256):
```json
{
  "schemaVersion": 1,
  "sourceSha256": "<actual source hash>",
  "candidateSha256": "<actual rendered WAV hash>",
  "codeSha256": "<actual script or reproducible code bundle hash>",
  "method": "Describe the algorithm and parameterization (max 500 characters)",
  "toolVersion": "Exact local tool/runtime version (max 500 characters)"
}
```

File hashes are checked; code hash and execution lineage are declarations, not authenticated proof or a sandbox. No arbitrary script or code bundle is executed. If the new method has latency, align it before submitting; never stretch or alter the original merely to pass the gates.

## 4. Shared quality checks and A/B

The experiment runs Standard independently, then the alternative. It verifies source identity, output identities and sample structure. It measures each saved WAV using the existing Sweet DAW analyzer and separately using FFmpeg loudnorm **input** statistics (the filter output is discarded; no normalization by the meter is delivered). Both meters must satisfy the requested LUFS target within 0.75 LU and the requested maximum True Peak. Cross-meter disagreement >1 LU or >0.5 dBTP fails. Saved WAV must have unchanged frame count, sample rate and channels, 24-bit PCM by measured bit depth, zero clipped samples and sample peak <0 dBFS. PLR loss <=3 dB versus original and (candidate only) Standard. PLR is peak minus integrated loudness, not full dynamic range or a perceptual score. Standard/Expert additionally inherit optimize's engine gates and limiter budget; external processing GR is **unknown**.

Three equally defined excerpts (10%, 50%, 90% of the range of valid window starts; up to one second at 12 kHz) compare per-channel waveform cosine similarity and mid/side energy. Active windows must have similarity >=0.70; established stereo side/mid must not change >6 dB. These are conservative, project-specific sanity checks, not full-song content matching, phase/audio forensic proof, spectral fidelity, or mastering standards. A legitimate phase-changing or stereo-changing processor can fail; inspect the method instead of bypassing the gate. A defect outside these windows or above the downsampling bandwidth can pass. No safe comparison output is produced on numeric failure.

If both candidates pass, a new, exclusive output directory contains standard.wav, candidate.wav and report.json. Status is REVIEW_REQUIRED, not COMPLETE. Report includes policy, source hash, recipe or provenance, both hashes, both meters, reasons, coherence windows and playbackGainDb. To compare, attenuate each file by its indicated playback gain to the lower of the two integrated loudness readings (never boost; do not rewrite the masters). Listen at the same gain/context, ideally blind with randomized order and on multiple playback systems. Compare vocal intelligibility, high-frequency texture, low end, transients, stereo/mono and artifacts. No actual audition, blind-test execution or preference is implied by the report; listening = NOT_EXECUTED. There is no automated perceptual winner or certification. If partial I/O fails, a new experiment directory may be incomplete; do not use it as a passed report.

## 5. Learning and reuse

Run two experiments on different source audio using the same recipe/method hash, method description and tool version, FFmpeg version and delivery settings. Have a human reviewer actually compare both pairs with level matching, then provide review.json:

```json
{
  "schemaVersion": 1,
  "decisions": [
    {"reportSha256":"<SHA-256 of experiment 1 report.json>","preferred":"candidate","levelMatched":true,"rationale":"Actual reviewer observation"},
    {"reportSha256":"<SHA-256 of experiment 2 report.json>","preferred":"candidate","levelMatched":true,"rationale":"Actual reviewer observation"}
  ]
}
```

```sh
sweet-daw lab learn exp-1 exp-2 --review review.json --out proposal.json
```

The lab rejects duplicate source hashes, identical control/candidate bytes, invalid or mismatched method/settings, nonpassing reports, changed files or measurements and absent candidate preferences. It remeasures both saved WAVs on both meters. Report/decision hashes verify bytes, not reviewer identity or the claim that differently hashed inputs are distinct musical content. Only self-attested listening decisions from the actual reviewer are allowed; agents must not manufacture them. Proposals are never automatically activated or published.

Expert proposal.json can be explicitly reused as --recipe for a future experiment, still subject to the same gates. Research proposal.json is a port request (method/code hash and evidence), not runnable code. To upstream it: recover and review original code; confirm permission/licensing, deterministic dependencies and bounds; compare source and Standard on independent licensed audio across genres; perform level-matched listening; add synthetic edge cases (silence, clipping, mono, stereo, phase, transients, sample rates, long audio), objective regression and relevant CLI/browser tests; review before merging or publishing. Do not train or self-modify the tool automatically.

## 6. Evidence ledger (checked 2026-12-14 JST)

| Source | Confirmed observation | Design inference / boundary |
| --- | --- | --- |
| ITU-R BS.1770-5 (Nov 2023), official [recommendation index](https://www.itu.int/rec/R-REC-BS.1770/en) | In-force loudness and true-peak measurement recommendation. | Measure both; the project analyzer is approximate, no compliance claim. |
| EBU R 128 v5 (Nov 2023), [official publication](https://tech.ebu.ch/publications/r128/) and [Tech 3341](https://tech.ebu.ch/publications/tech3341) | Broadcast target -23 LUFS, loudness range and true-peak descriptors; dedicated meter specification. | Separate targets from safety metrics; project target -14 is not EBU R 128. Formal meter conformance needs the EBU test signals. |
| FFmpeg [filters: equalizer and loudnorm](https://www.ffmpeg.org/ffmpeg-filters.html) (documentation retrieved 2026-12-14) | Peaking EQ supports gain and Q; loudnorm reports input statistics and true peak. | Fixed numeric recipe maps to allowed filters; measure without using the normalized audio. Independent implementation, not guaranteed measurement independence in the presence of shared standards or bugs. |
| ITU-R BS.1116-3 (Feb 2015), [official recommendation](https://www.itu.int/rec/R-REC-BS.1116-3-201502-I) | Subjective assessment is a distinct task. | Level-matched human comparison before preference and reuse; this tool does not implement formal BS.1116 testing. |
| Sweet DAW implementation at 78d373c7d9d72d12b1054e9eecb810c1e13d6de9 | optimize gates, measure, agent workflow and existing CLI contracts. | Reuse the baseline and keep arbitrary external algorithms outside the CLI. |

The numeric thresholds (0.75 LU, 3 dB PLR, 0.70 similarity, 6 dB side/mid) are conservative engineering policies, not evidence-backed perceptual cutoffs or universal quality standards. A meter may disagree, or a musically better result may violate a guard. Correlation cannot establish audio identity and objective tests do not establish preference. This is a bounded integration/validation design, not independent peer review. Revalidate against the specified meter and representative licensed music before changing defaults.

## 7. Developer checks and privacy

```sh
node --test cli/agent-optimize-tests.cjs cli/agent-lab-tests.cjs
npm run typecheck
npm run test
npm run test:cli
npm run build
npm run aimix:selftest
```

Node-test file names deliberately avoid Vitest's *.test.cjs discovery; all tests remain in test:cli. Lab module tests use actual local FFmpeg with an injected Standard runner, plus the bundled CLI smoke/integration checks in agent-tests.cjs. The full Sweet DAW engine must be verified separately. No UI changes; real UI/listening are separate checks.

Keep actual music, experiment reports, source hashes and private file IDs out of public source control. For the owner's development workflow, protect uncommitted work with Git Guard, retain project artifacts over 5,000,000 bytes in the approved private Drive with byte/hash/ID/path/URL verification and keep public code as the source of truth. Do not publish private audio or its identifiers in this repository. No unapproved sharing, model/API charges, auto-promotion, merging or releases.
