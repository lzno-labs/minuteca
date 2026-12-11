// The Engine backed by sherpa-onnx (Apache-2.0), installed only in desktop/ so the server never
// downloads native binaries. Speaker settings come from the spike in docs/adr/0005.
import { createRequire } from "node:module";
import { SAMPLE_RATE } from "./blocks.ts";
import { DEFAULT_SPEECH, modelName, modelPath, speechModel, type SpeechModelId } from "./models.ts";
import type { Engine } from "./pipeline.ts";

/**
 * Clustering threshold: 0.6 merged voices in the spike, 0.4 and 0.5 did not. A fixed number of
 * speakers (numClusters) merged two of three voices, so the count is never passed.
 */
export const DEFAULT_THRESHOLD = 0.5;

/** sherpa-onnx-node from desktop/node_modules (the command line). The desktop app passes its own. */
export function loadSherpa(): unknown {
  const require = createRequire(new URL("../package.json", import.meta.url));
  try {
    return require("sherpa-onnx-node");
  } catch {
    throw new Error("sherpa-onnx-node is not installed: run  npm ci --prefix desktop");
  }
}

/** The package's native functions, for the ones its JavaScript classes do not offer (see diarize). */
export function loadAddon(): unknown {
  try {
    return createRequire(new URL("../package.json", import.meta.url))("sherpa-onnx-node/addon.js");
  } catch {
    return null;
  }
}

type DiarizeAsync = (handle: unknown, samples: Float32Array, progress: (done: number, total: number) => number) => Promise<RawSegment[]>;
interface RawSegment {
  start: number;
  end: number;
  speaker: number;
}

/** A language Whisper can be told ("es"), or "" to let it detect one; anything else counts as "". */
export function whisperLanguage(code: unknown): string {
  return typeof code === "string" && /^[a-z]{2}$/.test(code) ? code : "";
}

export function sherpaEngine(
  dir: string,
  threads: number,
  module: unknown = loadSherpa(),
  model: SpeechModelId = DEFAULT_SPEECH,
  addon: unknown = loadAddon(),
  language = "",
): Engine {
  const sherpa = module as any;
  // sherpa-onnx-node 2.0.1 has speaker separation with progress, off the main thread, in its native
  // addon but not in its OfflineSpeakerDiarization class. Without it, the plain call (no progress).
  const diarizeAsync = (addon as { offlineSpeakerDiarizationProcessAsync?: DiarizeAsync } | null)?.offlineSpeakerDiarizationProcessAsync;
  const speech = speechModel(model);
  if (!speech) throw new Error(`unknown model ${model}`);
  const file = (name: string) => modelPath(dir, `${speech.folder}/${name}`);
  const diarizer = (threshold: number) =>
    new sherpa.OfflineSpeakerDiarization({
      segmentation: { pyannote: { model: modelPath(dir, "segmentation/model.onnx") }, numThreads: threads },
      embedding: { model: modelPath(dir, "embedding/wespeaker_en_voxceleb_resnet34_LM.onnx"), numThreads: threads },
      clustering: { numClusters: -1, threshold },
      minDurationOn: 0.3,
      minDurationOff: 0.5,
    });
  const recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig:
      speech.kind === "whisper"
        ? {
            // The meeting's language when the person chose one: on short or unclear turns, a Whisper
            // left to guess drifts into another language. Empty lets it detect the language per turn.
            whisper: { encoder: file("encoder.int8.onnx"), decoder: file("decoder.int8.onnx"), language: whisperLanguage(language), task: "transcribe", tailPaddings: -1 },
            tokens: file("tokens.txt"),
            numThreads: threads,
            provider: "cpu",
          }
        : {
            transducer: { encoder: file("encoder.int8.onnx"), decoder: file("decoder.int8.onnx"), joiner: file("joiner.int8.onnx") },
            tokens: file("tokens.txt"),
            numThreads: threads,
            provider: "cpu",
            modelType: "nemo_transducer",
          },
  });
  return {
    name: modelName(speech.id),
    async diarize(samples, threshold = DEFAULT_THRESHOLD, progress) {
      const d = diarizer(threshold);
      const raw: RawSegment[] = diarizeAsync
        ? await diarizeAsync(d.handle, samples, (done, total) => {
            progress?.(done, total);
            return 0;
          })
        : d.process(samples);
      return raw.map((s) => ({ start: s.start, end: s.end, speaker: s.speaker }));
    },
    recognize(samples) {
      const stream = recognizer.createStream();
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
      recognizer.decode(stream);
      const r = recognizer.getResult(stream);
      const told = speech.kind === "whisper" ? whisperLanguage(language) : "";
      return { text: r.text ?? "", tokens: r.tokens ?? [], timestamps: r.timestamps ?? [], durations: r.durations, lang: r.lang || told || undefined };
    },
  };
}
