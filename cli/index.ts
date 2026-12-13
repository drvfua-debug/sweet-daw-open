import { constants as fsConstants, lstatSync, openAsBlob, readFileSync } from "node:fs";
import { copyFile, link, lstat, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Browser } from "playwright-core";
import { IMPORT_LIMITS } from "@/audio/import/validateImportFiles";
import { inferStemRole } from "@/daw/model/Project";
import { sortFilesForStemImport } from "@/daw/project/importOrdering";
import { expandAudioFilesFromZip } from "@/daw/project/zipImport";
import type { BrowserInput, BrowserOptions } from "./browser";
import { inspectDependencies, launchBrowser, runCleaner } from "./dependencies";
import { masterWav, profiles, type MasterOptions } from "./master";
import { measureWav } from "./measure";

const help = `初めての方は sweet-daw guide で用途別の日本語ガイドを表示できます。
Usage:
  sweet-daw guide
  sweet-daw doctor
  sweet-daw check <song.wav|song.mp3>
  sweet-daw measure <song.wav>
  sweet-daw denoise <song.wav|song.mp3> -o <cleaned.wav> [--strategy <strength> | --preset <id>]
  sweet-daw master <song.wav> -o <master.wav> [--profile level|light|loud]
                   [--target-lufs=-14] [--ceiling=-1] [--bit-depth 16|24]
  sweet-daw optimize <mix.wav|stems.zip> -o <new.wav> [--profiles level,light]
                   [--target-lufs=-14] [--ceiling=-1] [--bit-depth 16|24]
                   [--reference <audio>] [--clean-stem <filename>] (repeatable)
  sweet-daw lab --help  (expert, research, learn)
  sweet-daw analyze <stems.zip> [--reference <audio>] [--clean-stems]
  sweet-daw finish <stems.zip> --output <mix.wav|project.swtd>
                   [--reference <audio>] [--clean-stems]
  sweet-daw --help | --version

Analyze runs Mix Doctor. Finish applies One-Tap AIMIX and writes a new file.
--clean-stems runs Suno Artifact Cleaner on WAV/MP3 stems before mixing.
Use --clean-stem <filename> (repeatable) for selected ZIP entries. Either cleaning
option accepts --strategy conservative|balanced|more_repair or --preset <id>.
Reports are JSON on stdout. Set SWEET_DAW_CHROMIUM to use a system browser.
`;

const maxAudioFiles = IMPORT_LIMITS.maxFiles;
const maxFileBytes = IMPORT_LIMITS.maxSingleFileBytes;
const maxTotalBytes = IMPORT_LIMITS.maxTotalBytes;
const browserOperationTimeoutMs = 10 * 60_000;

class UsageError extends Error {}

function parseCommand(args: string[]) {
  const [command, ...rest] = args;
  if (!command || (args.length === 1 && ["--help", "-h"].includes(command))) return { command: "help" } as const;
  if (command === "--version" && args.length === 1) return { command: "version" } as const;
  if (command === "guide" && !rest.length) return { command: "guide" } as const;
  if (command === "doctor" && !rest.length) return { command: "doctor" } as const;
  if (command !== "analyze" && command !== "finish" && command !== "check" && command !== "measure" && command !== "master" && command !== "denoise") {
    throw new UsageError(`Unknown command: ${command}`);
  }
  const zip = command === "analyze" || command === "finish";
  const writes = command === "finish" || command === "master" || command === "denoise";
  const repairFlags = ["strategy", "preset"];
  const stemFlags = ["reference", "clean-stem", "clean-stems", ...repairFlags];
  const allowed: Record<typeof command, string[]> = {
    analyze: stemFlags, finish: ["output", ...stemFlags], check: [], measure: [],
    denoise: ["output", ...repairFlags], master: ["output", "profile", "target-lufs", "ceiling", "bit-depth"],
  };
  let parsed;
  try {
    parsed = parseArgs({
      args: rest, allowPositionals: true, tokens: true,
      options: {
        help: { type: "boolean", short: "h" }, output: { type: "string", short: "o" },
        reference: { type: "string" }, "clean-stems": { type: "boolean" },
        "clean-stem": { type: "string", multiple: true },
        strategy: { type: "string" }, preset: { type: "string" },
        profile: { type: "string" }, "target-lufs": { type: "string" },
        ceiling: { type: "string" }, "bit-depth": { type: "string" },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const { values, tokens, positionals: [input, ...extra] } = parsed;
  if (values.help) return { command: "help" } as const;
  const invalid = Object.keys(values).find(key => !allowed[command].includes(key));
  if (invalid) throw new UsageError(`Unsupported option for ${command}: --${invalid}`);
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option" || token.name === "clean-stem") continue;
    if (seen.has(token.name)) throw new UsageError(`Specify --${token.name} only once.`);
    seen.add(token.name);
  }
  const extensions = zip ? [".zip"] : command === "master" || command === "measure" ? [".wav"] : [".wav", ".mp3"];
  if (!input || !extensions.includes(extname(input).toLowerCase()) || extra.length) {
    throw new UsageError(`Specify one input file (${extensions.join(" or ")}).`);
  }
  const output = values.output ? resolve(values.output) : undefined;
  const extension = output ? extname(output).toLowerCase() : "";
  const outputFormat = extension === ".wav" ? "wav" : extension === ".swtd" && command === "finish" ? "swtd" : undefined;
  if (writes && !outputFormat) throw new UsageError(command === "finish" ? "Specify --output <mix.wav|project.swtd>." : "Specify --output <new.wav>.");
  if (values.reference === "") throw new UsageError("Specify an audio file after --reference.");

  const selected = values["clean-stem"] ?? [];
  if (selected.some(name => !name.trim()) || new Set(selected).size !== selected.length) {
    throw new UsageError("Each --clean-stem must specify a different nonempty filename.");
  }
  const cleanStems = values["clean-stems"] ?? false;
  if (cleanStems && selected.length) throw new UsageError("Choose --clean-stems or one or more --clean-stem names.");
  const repair = cleanStems || selected.length > 0 || command === "denoise";
  if ((values.preset !== undefined || values.strategy !== undefined) && !repair) throw new UsageError("Select stems to clean before choosing a repair setting.");
  if (values.preset !== undefined && (values.strategy !== undefined || !values.preset.trim())) throw new UsageError("Specify one nonempty --preset or a --strategy.");
  if (values.strategy !== undefined && !["conservative", "balanced", "more_repair"].includes(values.strategy)) throw new UsageError("Unknown repair strategy.");
  const repairArgs = values.preset ? ["--preset", values.preset] : ["--strategy", values.strategy ?? "conservative"];
  const profile = values.profile ?? "light";
  if (!Object.hasOwn(profiles, profile)) throw new UsageError("--profile must be level, light or loud.");
  const depth = values["bit-depth"] ?? "24";
  if (depth !== "16" && depth !== "24") throw new UsageError("--bit-depth must be 16 or 24.");
  const mastering: MasterOptions = {
    profile: profile as keyof typeof profiles, targetLufs: numberOption(values["target-lufs"], "--target-lufs", -24, -6),
    ceiling: numberOption(values.ceiling, "--ceiling", -6, -1), bitDepth: depth === "16" ? "pcm16" : "pcm24",
  };
  return {
    command, input: resolve(input), output, outputFormat, mastering, selected, cleanStems, repairArgs,
    reference: values.reference ? resolve(values.reference) : undefined,
  } as const;
}

function numberOption(value: string | undefined, name: string, min: number, max: number) {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!value.trim() || !Number.isFinite(number) || number < min || number > max) throw new UsageError(`${name} must be between ${min} and ${max}.`);
  return number;
}

async function audioFileSize(path: string, limit: number) {
  const info = await stat(path);
  if (!info.isFile() || info.size === 0) throw new Error(`Expected a nonempty regular file: ${path}`);
  if (info.size > limit) throw new Error(`File exceeds the ${limit / 1024 ** 2} MiB input limit: ${path}`);
  return info.size;
}

async function callCleaner(command: "repair" | "check", args: string[], name: string) {
  try {
    const { stdout } = await runCleaner([command, ...args]);
    const report = JSON.parse(stdout);
    if (report.schemaVersion !== 1 || report.command !== command) {
      throw new Error("Unexpected Artifact Cleaner report.");
    }
    return report;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean; signal?: string };
    if (failure.code === "ENOENT") {
      throw new Error("Install suno-artifact-cleaner or set SWEET_DAW_ARTIFACT_CLEANER to its CLI path.");
    }
    if (failure.killed && failure.signal === "SIGKILL") throw new Error(`Artifact Cleaner timed out for ${name}.`);
    if (args.includes("--stem-mode") && /unknown option[^\n]*--stem-mode/i.test(failure.stderr ?? "")) {
      throw new Error("Update suno-artifact-cleaner to a build with --stem-mode support for ZIP stem repair.");
    }
    throw new Error(`Artifact Cleaner failed for ${name}: ${failure.stderr?.trim() || failure.message}`);
  }
}

async function repairAudio(input: string, output: string, name: string, settings: string[], stemMode = false) {
  const extra = stemMode ? ["--stem-mode"] : [];
  const report = await callCleaner("repair", [input, "--output", output, ...settings, ...extra, "--bit-depth", "24"], name);
  if (report.output !== output || !report.comparison) throw new Error("Unexpected repair report.");
  return report;
}

async function inspectInputs(zipPath: string, reference: string | undefined, cleanStems: boolean, selected: string[]) {
  await audioFileSize(zipPath, maxTotalBytes);
  const referenceBytes = reference ? await audioFileSize(reference, maxFileBytes) : 0;
  const archive = await openAsBlob(zipPath);
  const entries = await expandAudioFilesFromZip(new File([archive], basename(zipPath)), {
    maxFiles: maxAudioFiles,
    maxFileBytes,
    maxTotalBytes: maxTotalBytes - referenceBytes,
  });
  const stems = sortFilesForStemImport(entries).map(({ name, file }) => {
    const role = inferStemRole(name);
    return { name, file, role, repair: role !== "reference" && (cleanStems || selected.includes(name)) };
  });
  if (!stems.some(({ role }) => role !== "reference")) throw new Error("The ZIP must contain at least one supported audio stem.");
  if (stems.filter(({ role }) => role === "reference").length + Number(Boolean(reference)) > 1) {
    throw new Error("Supply one reference mix, either in the ZIP or with --reference.");
  }
  for (const name of selected) {
    if (stems.filter(stem => stem.name === name && stem.role !== "reference").length !== 1) {
      throw new Error(`--clean-stem must match one work stem by its imported filename: ${name}`);
    }
  }
  if (stems.some(({ name, repair }) => repair && !/\.(wav|mp3)$/i.test(name))) {
    throw new Error("Artifact Cleaner requires WAV or MP3 work stems.");
  }
  if (stems.some(({ file }) => !file.size)) throw new Error("The ZIP contains an empty audio stem.");
  return { stems, referenceBytes };
}

function validateTotalBytes(totalBytes: number) {
  if (totalBytes > maxTotalBytes) throw new Error(`Audio inputs exceed the ${maxTotalBytes / 1024 ** 2} MiB total limit.`);
}

async function prepareInputs(archiveInputs: Awaited<ReturnType<typeof inspectInputs>>, reference: string | undefined, repairArgs: string[], temp: string) {
  const paths: string[] = [];
  const inputs: BrowserInput[] = [];
  const repairs = [];
  let totalBytes = archiveInputs.referenceBytes;
  for (const stem of archiveInputs.stems) if (!stem.repair) totalBytes += stem.file.size;
  for (const [index, { name, file, role, repair }] of archiveInputs.stems.entries()) {
    // ZIP entry names are metadata only. The filesystem paths are generated here.
    const path = join(temp, `${index}${extname(name).toLowerCase()}`);
    await writeFile(path, file.stream(), { flag: "wx" });
    if (repair) {
      const cleaned = join(temp, `${index}-cleaned.wav`);
      const report = await repairAudio(path, cleaned, name, repairArgs, true);
      repairs.push({ name, presetId: report.presetId, strategy: report.strategy, comparison: report.comparison });
      totalBytes += await audioFileSize(cleaned, maxFileBytes);
      validateTotalBytes(totalBytes);
      paths.push(cleaned);
      inputs.push({ name: name.replace(/\.[^.]+$/, ".wav"), role, mimeType: "audio/wav" });
    } else {
      paths.push(path);
      inputs.push({ name, role, mimeType: file.type });
    }
  }
  if (reference) {
    paths.push(reference);
    inputs.push({ name: basename(reference), role: "reference", mimeType: "" });
  }
  return { paths, inputs, repairs };
}

async function runInBrowser(browser: Browser, paths: string[], options: BrowserOptions, output?: string) {
  const page = await browserOperation(browser, "starting the audio runner", async () => {
    const page = await browser.newPage({ acceptDownloads: true, serviceWorkers: "block" });
    page.setDefaultTimeout(30_000);
    const runner = "https://sweet-daw.invalid/";
    await page.route("**/*", (route) => (
      route.request().url() === runner
        ? route.fulfill({ contentType: "text/html", body: '<input id="audio" type="file" multiple>' })
        : route.abort()
    ));
    await page.goto(runner);
    await page.addScriptTag({ path: join(__dirname, "browser.js") });
    await page.locator("#audio").setInputFiles(paths);
    return page;
  });
  const report = await browserOperation(browser, "processing the audio", () =>
    page.evaluate((settings) => window.sweetDawCli.run(settings), options));
  if (!output) return report;
  const { savedWav } = await saveNewOutput(output, staged => browserOperation(browser, "saving the output", async () => {
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: browserOperationTimeoutMs }),
      page.evaluate(() => window.sweetDawCli.download()),
    ]);
    await download.saveAs(staged);
  }));
  return { ...report, savedWav };
}

async function browserOperation<T>(browser: Browser, action: string, run: () => Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const failure = new Error(`Chromium timed out while ${action}.`);
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(failure), browserOperationTimeoutMs);
  });
  try {
    return await Promise.race([run(), deadline]);
  } catch (error) {
    if (error === failure) await browser.close().catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function publishNewFile(staged: string, output: string): Promise<void> {
  try {
    await link(staged, output);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EXDEV" && code !== "EPERM" && code !== "ENOTSUP" && code !== "EOPNOTSUPP") {
      throw error;
    }
    await copyFile(staged, output, fsConstants.COPYFILE_EXCL);
  }
}

async function saveNewOutput<T>(output: string, write: (staged: string) => Promise<T>) {
  const temp = await mkdtemp(join(dirname(output), ".sweet-daw-"));
  try {
    const extension = extname(output).toLowerCase();
    const staged = join(temp, `output${extension}`);
    const result = await write(staged);
    const info = await lstat(staged);
    if (!info.isFile() || !info.size) throw new Error(`Expected a nonempty regular output file: ${output}`);
    let savedWav;
    if (extension === ".wav") {
      if (info.size > maxTotalBytes) throw new Error(`WAV output exceeds the ${maxTotalBytes / 1024 ** 2} MiB limit: ${output}`);
      savedWav = await measureWav(staged);
    }
    await publishNewFile(staged, output);
    return { result, savedWav };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`Output already exists: ${output}`);
    throw error;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function main(args: string[], emit: (report: object) => void = printReport) {
  if (args[0] === "lab") {
    const { lab, LabUsageError } = require("./agent-lab.cjs");
    try {
      const result = await lab(args.slice(1), async (subargs: string[]) => {
        let captured: object | undefined;
        await main(subargs, (report) => { captured = { schemaVersion: 1, ...report }; });
        if (!captured) throw new Error("No report from lab stage.");
        return captured;
      });
      if (result.help) process.stdout.write(result.help);
      else {
        emit(result);
        if (result.status === "FAILED" && emit === printReport) process.exitCode = 1;
      }
    } catch (error) {
      if (error instanceof LabUsageError) throw new UsageError((error as Error).message);
      throw error;
    }
    return;
  }
  if (args[0] === "optimize") {
    const { optimize, OptimizeUsageError } = require("./agent-optimize.cjs");
    try {
      const result = await optimize(args.slice(1), async (subargs: string[]) => {
        let captured: object | undefined;
        await main(subargs, (report) => { captured = { schemaVersion: 1, ...report }; });
        if (!captured) throw new Error("No report from optimization stage.");
        return captured;
      }, publishNewFile);
      if (result.help) process.stdout.write(result.help);
      else {
        emit(result);
        if (result.status !== "COMPLETE" && emit === printReport) process.exitCode = 1;
      }
    } catch (error) {
      if (error instanceof OptimizeUsageError) throw new UsageError((error as Error).message);
      throw error;
    }
    return;
  }
  const options = parseCommand(args);
  if (options.command === "guide") {
    process.stdout.write(readFileSync(join(__dirname, "SKILL.md"), "utf8").replace(/^---\n[\s\S]*?\n---\n+/, ""));
    return;
  }
  if (options.command === "help") {
    process.stdout.write(help);
    return;
  }
  if (options.command === "version") {
    const { version } = JSON.parse(readFileSync(join(__dirname, "../package.json"), "utf8"));
    process.stdout.write(`${version}\n`);
    return;
  }
  if (options.command === "doctor") {
    emit({ command: "doctor", ...await inspectDependencies() });
    return;
  }
  const { command, output, outputFormat, input, reference, cleanStems, selected, repairArgs } = options;
  if (output && lstatSync(output, { throwIfNoEntry: false })) throw new Error(`Output already exists: ${output}`);
  const print = (report: object) => emit({ command, input, output, ...report });
  if (command === "check") {
    await audioFileSize(input, maxFileBytes);
    print({ artifactCleaner: await callCleaner("check", [input], basename(input)) });
    return;
  }
  if (command === "measure") {
    await audioFileSize(input, maxTotalBytes);
    print({ savedWav: await measureWav(input) });
    return;
  }
  if (command === "denoise" && output) {
    await audioFileSize(input, maxFileBytes);
    const { result, savedWav } = await saveNewOutput(output, staged =>
      repairAudio(input, staged, basename(input), repairArgs));
    print({ artifactCleaner: { ...result, output }, savedWav });
    return;
  }
  if (command === "master" && output) {
    await audioFileSize(input, maxFileBytes);
    const { wav, report } = await masterWav(input, options.mastering);
    const { savedWav } = await saveNewOutput(output, staged => writeFile(staged, wav.stream(), { flag: "wx" }));
    print({ mastering: report, savedWav });
    return;
  }
  const archiveInputs = await inspectInputs(input, reference, cleanStems, selected);
  const browser = await launchBrowser();
  try {
    const temp = await mkdtemp(join(tmpdir(), "sweet-daw-"));
    try {
      const { paths, inputs, repairs } = await prepareInputs(archiveInputs, reference, repairArgs, temp);
      const report = await runInBrowser(browser, paths, { title: basename(input).slice(0, -4), inputs, outputFormat }, output);
      print({ outputFormat, artifactCleaner: repairs.length ? repairs : undefined, ...report });
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  } finally {
    await browser.close();
  }
}

function printReport(report: object) {
  process.stdout.write(`${JSON.stringify({ schemaVersion: 1, ...report }, null, 2)}\n`);
}

main(process.argv.slice(2)).catch((error: Error) => {
  process.stderr.write(`${error.message}\n`);
  if (error instanceof UsageError) process.stderr.write("Run sweet-daw --help for usage.\n");
  process.exitCode = error instanceof UsageError ? 2 : 1;
});
