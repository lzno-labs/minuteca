// Local transcription: speaker separation first, then speech recognition per voice turn
// (docs/design/desktop-app.md). The engine is injected, so this file has no native code.
import { round } from "../../src/server/transcriber/transcriber.ts";
import type { Block } from "../../src/server/transcriber/transcriber.ts";
import { mostFrequent, SAMPLE_RATE, type Recognized, type Segment, sentencesFrom, splitLong, toBlocks, windowsFrom } from "./blocks.ts";
import { MODEL_NAME } from "./models.ts";

export interface Engine {
  /** What goes in the transcript's `model` field (models.ts, modelName). */
  name?: string;
  /**
   * Speaker turns. A lower threshold splits voices more readily, a higher one merges them.
   * `progress` gets how many parts of the audio are done, when the engine can tell.
   */
  diarize(samples: Float32Array, threshold?: number, progress?: (done: number, total: number) => void): Segment[] | Promise<Segment[]>;
  recognize(samples: Float32Array): Recognized;
}

/** minuteca transcript format v1 (ADR-0002) with the provider that ran on this computer. */
export interface LocalTranscript {
  format: "minuteca-transcript";
  version: 1;
  provider: "local";
  model: string;
  language: string | null;
  duration: number;
  blocks: Block[];
}

export interface Steps {
  /** Speaker separation: parts of the audio done, of the total (only if the engine reports it). */
  separating?(done: number, total: number): void;
  separated?(voices: number, windows: number): void;
  /** Speech recognition: voice turns done, and the seconds of speech in them, of the totals. */
  recognized?(done: number, total: number, seconds: number, totalSeconds: number): void;
}

export async function transcribe(engine: Engine, samples: Float32Array, threshold?: number, steps: Steps = {}): Promise<LocalTranscript> {
  const segments = await engine.diarize(samples, threshold, steps.separating);
  const windows = splitLong(windowsFrom(segments), samples);
  steps.separated?.(new Set(segments.map((s) => s.speaker)).size, windows.length);
  const langs: (string | undefined)[] = [];
  // Turns differ in length, so progress counts seconds of speech: the time left follows it better.
  const totalSeconds = windows.reduce((n, w) => n + (w.end - w.start), 0);
  let seconds = 0;
  const pieces = windows.map((w, i) => {
    const r = engine.recognize(samples.subarray(Math.floor(w.start * SAMPLE_RATE), Math.ceil(w.end * SAMPLE_RATE)));
    langs.push(r.lang);
    seconds += w.end - w.start;
    steps.recognized?.(i + 1, windows.length, seconds, totalSeconds);
    return { ...w, text: r.text, sentences: sentencesFrom(r, w.start, w.end - w.start) };
  });
  return {
    format: "minuteca-transcript",
    version: 1,
    provider: "local",
    model: engine.name ?? MODEL_NAME,
    // Whisper reports the language it heard; Parakeet v3 detects it on its own and does not say.
    language: mostFrequent(langs),
    duration: round(samples.length / SAMPLE_RATE),
    blocks: toBlocks(pieces),
  };
}
