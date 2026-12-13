import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, resolve } from "node:path";
import { promisify } from "node:util";
import type { Browser } from "playwright-core";

const runFile = promisify(execFile);
const probeTimeoutMs = 5_000;
const browserLaunchTimeoutMs = 15_000;
const cleanerTimeoutMs = 10 * 60_000;

type Dependency = { available: true; version: string } | { available: false; message: string };

function cleanerInvocation(args: string[]) {
  const program = process.env.SWEET_DAW_ARTIFACT_CLEANER || "suno-artifact-cleaner";
  return /\.[cm]?js$/i.test(program)
    ? { program: process.execPath, args: [resolve(program), ...args] }
    : { program, args };
}

export async function runCleaner(args: string[]) {
  const invocation = cleanerInvocation(args);
  return runFile(invocation.program, invocation.args, {
    timeout: cleanerTimeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 ** 2,
    windowsHide: true,
  });
}

export async function launchBrowser(): Promise<Browser> {
  const { chromium } = await import("playwright-core");
  const configured = process.env.SWEET_DAW_CHROMIUM || undefined;
  const options = { chromiumSandbox: true, headless: true, timeout: browserLaunchTimeoutMs };
  let sandboxUnavailable = false;
  try {
    return await chromium.launch({ ...options, executablePath: configured });
  } catch (error) {
    const message = errorMessage(error);
    sandboxUnavailable = /No usable sandbox/i.test(message);
    if (configured || (!sandboxUnavailable && !/Executable doesn't exist/i.test(message))) throw error;
  }

  const programs = process.platform === "win32"
    ? ["chrome.exe", "chromium.exe"]
    : ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
  const paths = new Set(await Promise.all(programs.map(findExecutable)));
  for (const executablePath of paths) {
    if (!executablePath) continue;
    try {
      return await chromium.launch({ ...options, executablePath });
    } catch {
      continue;
    }
  }

  const issue = sandboxUnavailable ? "Playwright Chromium could not start its sandbox." : "Chromium is unavailable.";
  throw new Error(`${issue} Set SWEET_DAW_CHROMIUM to a working executable or install Chromium with playwright-core install chromium.`);
}

async function findExecutable(program: string) {
  for (const directory of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    const path = resolve(directory, program);
    try {
      await access(path, constants.X_OK);
      return path;
    } catch {
      continue;
    }
  }
}

async function probeVersion(program: string, args: string[]): Promise<Dependency> {
  try {
    const { stdout, stderr } = await runFile(program, args, {
      timeout: probeTimeoutMs,
      killSignal: "SIGKILL",
      maxBuffer: 64 * 1024,
      windowsHide: true,
    });
    const output = (stdout.trim() || stderr.trim()).split(/\r?\n/, 1)[0];
    const version = output.match(/\d+(?:\.\d+)+(?:[-+][0-9A-Za-z.+-]+)?/)?.[0];
    return version ? { available: true, version } : { available: false, message: "Version was not reported." };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { killed?: boolean };
    const message = failure.code === "ENOENT" ? "Executable was not found." : failure.killed ? "Version check timed out." : "Version check failed.";
    return { available: false, message };
  }
}

async function probeBrowser(): Promise<Dependency> {
  try {
    const browser = await launchBrowser();
    try {
      return { available: true, version: browser.version() };
    } finally {
      await browser.close();
    }
  } catch (error) {
    return { available: false, message: errorMessage(error).split("\n", 1)[0] };
  }
}

export async function inspectDependencies() {
  const node: Dependency = Number(process.versions.node.split(".", 1)[0]) >= 22
    ? { available: true, version: process.versions.node }
    : { available: false, message: `Node.js 22 or later is required (running ${process.version}).` };
  const cleaner = cleanerInvocation(["--version"]);
  const [chromium, artifactCleaner, ffmpeg, ffprobe] = await Promise.all([
    probeBrowser(),
    probeVersion(cleaner.program, cleaner.args),
    probeVersion("ffmpeg", ["-version"]),
    probeVersion("ffprobe", ["-version"]),
  ]);
  const repair = node.available && artifactCleaner.available && ffmpeg.available && ffprobe.available;
  const stems = node.available && chromium.available;
  return {
    dependencies: { node, chromium, artifactCleaner, ffmpeg, ffprobe },
    commands: {
      check: repair, denoise: repair, measure: node.available, master: node.available,
      analyze: stems, finish: stems, analyzeWithCleaner: stems && repair, finishWithCleaner: stems && repair,
      optimizeWav: node.available, optimizeZip: stems, optimizeZipWithCleaner: stems && repair,
      labExpert: node.available && ffmpeg.available, labResearch: node.available && ffmpeg.available,
      labLearn: node.available && ffmpeg.available,
    },
  };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
