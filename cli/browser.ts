import { buildPeakSummary } from "@/audio/analysis/PeakBuilder";
import { audioBufferRegistry } from "@/audio/engine/AudioBufferRegistry";
import { audioEngine } from "@/audio/engine/AudioEngine";
import { renderProjectOfflineWithReport } from "@/audio/engine/OfflineRenderer";
import { encodeWavFromAudioBuffer } from "@/audio/export/WavEncoder";
import { runAutoReferenceMixPipeline } from "@/daw/auto/autoReferenceMixPipeline";
import { resolveStableExportSampleRate } from "@/daw/export/ExportConsistency";
import { analyzeMixDoctor } from "@/daw/mix/mixDoctorEngine";
import { analyzeRenderedBuffer } from "@/daw/mix/renderDamageGuard";
import type { StemRole } from "@/daw/model/Project";
import { createProjectPackage, downloadBlob } from "@/daw/project/ProjectSerializer";
import { useDawStore } from "@/daw/store/dawStore";

export type BrowserInput = { name: string; role: StemRole; mimeType: string };
export type BrowserOptions = {
  title: string;
  inputs: BrowserInput[];
  outputFormat?: "wav" | "swtd";
};

async function run({ inputs, title, outputFormat }: BrowserOptions) {
  const files = Array.from(document.querySelector<HTMLInputElement>("#audio")?.files ?? []);
  if (files.length !== inputs.length) throw new Error("Chromium did not receive every input file.");

  useDawStore.setState(({ project }) => ({ project: { ...project, title } }));
  const imported = [];
  try {
    for (const [index, { name, role, mimeType }] of inputs.entries()) {
      const file = new File([files[index]], name, { type: mimeType });
      const [{ fileRef, buffer }] = await audioEngine.importFiles([file]);
      useDawStore.getState().addImportedAsset({ ...fileRef, role }, buildPeakSummary(buffer));
      imported.push({ id: fileRef.id, name, role, durationSec: buffer.duration, channels: buffer.numberOfChannels });
    }
  } finally {
    await audioEngine.suspendForOfflineExport();
  }

  const { project, waveformPeaks } = useDawStore.getState();
  const sampleRate = resolveStableExportSampleRate(project);
  if (!outputFormat) {
    const { buffer, warnings } = await renderProjectOfflineWithReport(project, audioBufferRegistry, {
      sampleRate,
      renderPaddingSec: 0,
      maxDurationSec: 60,
    });
    const renderedMetrics = analyzeRenderedBuffer(buffer);
    return {
      imported,
      rendered: { durationSec: buffer.duration, sampleRate, ...renderedMetrics },
      mixDoctor: analyzeMixDoctor(project, waveformPeaks, { mode: "light", target: "clean", renderedMetrics }),
      warnings,
    };
  }

  const { before: _before, after: mixedProject, aimixReference: _aimixReference, ...aimix } =
    runAutoReferenceMixPipeline(project, waveformPeaks);
  if (!aimix.ok) throw new Error(aimix.message);
  if (outputFormat === "swtd") {
    outputBlob = await createProjectPackage(mixedProject, async (id) => audioBufferRegistry.getFile(id));
    return { imported, aimix };
  }

  const { buffer, warnings } = await renderProjectOfflineWithReport(mixedProject, audioBufferRegistry, {
    sampleRate: resolveStableExportSampleRate(mixedProject),
  });
  const master = mixedProject.master;
  outputBlob = encodeWavFromAudioBuffer(buffer, {
    bitDepth: master.exportBitDepth,
    normalizePeak: master.exportNormalizePeak,
    peakTargetDb: master.exportPeakTargetDb,
    dither: master.exportBitDepth === "pcm16" && master.exportDither,
  });
  return {
    imported,
    aimix,
    rendered: {
      durationSec: buffer.duration,
      sampleRate: buffer.sampleRate,
      channels: buffer.numberOfChannels,
      bitDepth: master.exportBitDepth,
      ...analyzeRenderedBuffer(buffer),
    },
    warnings,
  };
}

let outputBlob: Blob | undefined;
function download() {
  if (!outputBlob) throw new Error("Sweet DAW did not produce an output file.");
  downloadBlob(outputBlob, "sweet-daw-output");
}

declare global {
  interface Window {
    sweetDawCli: { run: typeof run; download: typeof download };
  }
}

window.sweetDawCli = { run, download };
