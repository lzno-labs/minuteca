import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  accessToken, bundleOf, challengeOf, errorCode, externalAllowed, isMeetingId, linkInArgs, macArchive, newVerifier, releaseFileUrl, replaceable, sameOrigin,
  serverOrigin, SWAP_SCRIPT, toFloat32, toInt16, pickMode, LOCAL_PORTS, portsToTry, localOptions, localEnv, DEFAULT_LOCAL_OPTIONS,
  uploadPlan, importBody, type LocalMeeting,
} from "../../desktop/app/core.ts";
import { challengeMatches } from "../../src/server/crypto.ts";

describe("desktop app helpers", () => {
  it("accepts https servers, and http only on this computer", () => {
    expect(serverOrigin("https://minuteca.lzno.app/")).toBe("https://minuteca.lzno.app");
    expect(serverOrigin(" http://localhost:8787/x ")).toBe("http://localhost:8787");
    expect(serverOrigin("http://minuteca.example.org")).toBeNull();
    expect(serverOrigin("https://user:pass@minuteca.example.org")).toBeNull();
    expect(serverOrigin("file:///etc/passwd")).toBeNull();
    expect(serverOrigin(undefined)).toBeNull();
  });

  it("makes a secret the server accepts for its challenge", async () => {
    const verifier = newVerifier();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const challenge = challengeOf(verifier);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(await challengeMatches(verifier, challenge)).toBe(true);
    expect(await challengeMatches(newVerifier(), challenge)).toBe(false);
  });

  it("reads only well formed sign-in links", () => {
    const t = "a".repeat(64);
    expect(accessToken(`minuteca://acceso?t=${t}`)).toBe(t);
    expect(accessToken(`minuteca:///acceso?t=${t}`)).toBe(t);
    expect(accessToken(`minuteca://acceso?t=${t.slice(1)}`)).toBeNull();
    expect(accessToken(`minuteca://otra?t=${t}`)).toBeNull();
    expect(accessToken(`https://minuteca.lzno.app/acceso?t=${t}`)).toBeNull();
    expect(accessToken(null)).toBeNull();
    expect(linkInArgs(["/app/minuteca", "--flag", `minuteca://acceso?t=${t}`])).toBe(`minuteca://acceso?t=${t}`);
    expect(linkInArgs(["/app/minuteca"])).toBeNull();
  });

  it("keeps the window on its server and opens only web pages and mail outside", () => {
    const o = "https://minuteca.lzno.app";
    expect(sameOrigin("https://minuteca.lzno.app/?m=1", o)).toBe(true);
    expect(sameOrigin("https://minuteca.lzno.app.evil.org/", o)).toBe(false);
    expect(sameOrigin("not a url", o)).toBe(false);
    expect(externalAllowed("https://example.org")).toBe(true);
    expect(externalAllowed("mailto:soporte@lzno.app")).toBe(true);
    expect(externalAllowed("file:///Applications/Calculator.app")).toBe(false);
    expect(externalAllowed("smb://server/share")).toBe(false);
  });

  it("checks meeting ids and error codes before they reach a URL or the page", () => {
    expect(isMeetingId(crypto.randomUUID())).toBe(true);
    expect(isMeetingId("../../etc")).toBe(false);
    expect(isMeetingId(42)).toBe(false);
    expect(errorCode("decode_failed")).toBe("decode_failed");
    expect(errorCode("anything else")).toBe("generic");
  });

  it("round trips audio through 16-bit PCM", () => {
    const f = new Float32Array([0, 0.5, -0.5, 1, -1, 2]);
    const back = toFloat32(toInt16(f));
    expect(Array.from(toInt16(f))).toEqual([0, 16383, -16384, 32767, -32768, 32767]);
    expect(back[1]).toBeCloseTo(0.5, 3);
    expect(back[4]).toBe(-1);
  });
});

describe("updates on a Mac without a Developer ID (ADR 0008)", () => {
  const feed = [
    { url: "minuteca-mac-x64.zip", sha512: "x" },
    { url: "minuteca-mac-arm64.zip", sha512: "a" },
    { url: "minuteca-mac-arm64.dmg", sha512: "d" },
  ];

  it("picks this chip's archive and only downloads fixed names of plain versions", () => {
    expect(macArchive(feed, "arm64")?.sha512).toBe("a");
    expect(macArchive(feed, "x64")?.sha512).toBe("x");
    expect(macArchive(undefined, "arm64")).toBeNull();
    expect(releaseFileUrl("0.1.3", "minuteca-mac-arm64.zip")).toBe("https://github.com/lzno-labs/minuteca/releases/download/v0.1.3/minuteca-mac-arm64.zip");
    expect(releaseFileUrl("0.1.3/../../x", "minuteca-mac-arm64.zip")).toBeNull();
    expect(releaseFileUrl("0.1.3", "../evil.zip")).toBeNull();
  });

  it("finds its own bundle, and never replaces one on the disk image or in a translocated copy", () => {
    expect(bundleOf("/Applications/minuteca.app/Contents/MacOS/minuteca")).toBe("/Applications/minuteca.app");
    expect(bundleOf("/usr/bin/node")).toBeNull();
    expect(replaceable("/Applications/minuteca.app")).toBe(true);
    expect(replaceable("/Volumes/minuteca/minuteca.app")).toBe(false);
    expect(replaceable("/private/var/folders/x/AppTranslocation/ABC/d/minuteca.app")).toBe(false);
  });

  // The swap runs in /bin/sh with open and xattr stubbed: on success the new bundle is in place and
  // the app reopens; if the new one is missing, the old one stays.
  it.skipIf(process.platform === "win32")("swaps the bundle after the app ends, and keeps the old one if the swap fails", () => {
    const root = mkdtempSync(join(tmpdir(), "minuteca-swap-"));
    try {
      const bin = join(root, "bin");
      mkdirSync(bin);
      for (const tool of ["open", "xattr"]) {
        writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${root}/calls.log"\n`);
        chmodSync(join(bin, tool), 0o755);
      }
      const setup = (withNext: boolean) => {
        const app = join(root, "minuteca.app");
        const work = mkdtempSync(join(root, ".minuteca-update-"));
        rmSync(app, { recursive: true, force: true });
        mkdirSync(app);
        writeFileSync(join(app, "version"), "old");
        const next = join(work, "minuteca.app");
        if (withNext) {
          mkdirSync(next);
          writeFileSync(join(next, "version"), "new");
        }
        return { app, work, next };
      };
      const swap = (env: Record<string, string>) =>
        spawnSync("/bin/sh", ["-c", SWAP_SCRIPT], { env: { PATH: `${bin}:/usr/bin:/bin`, PID: "999999", REOPEN: "1", ...env } });

      const ok = setup(true);
      expect(swap({ APP: ok.app, NEXT: ok.next, WORK: ok.work }).status).toBe(0);
      expect(readFileSync(join(ok.app, "version"), "utf8")).toBe("new");
      expect(existsSync(ok.work)).toBe(false);
      expect(readFileSync(join(root, "calls.log"), "utf8")).toContain(`open ${ok.app}`);

      const bad = setup(false);
      swap({ APP: bad.app, NEXT: bad.next, WORK: bad.work, REOPEN: "0" });
      expect(readFileSync(join(bad.app, "version"), "utf8")).toBe("old");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("local mode (docs/adr/0009)", () => {
  it("keeps the saved mode, else the cloud for an app signed in there, else this computer", () => {
    expect(pickMode("local", true)).toBe("local");
    expect(pickMode("cloud", false)).toBe("cloud");
    expect(pickMode(undefined, true)).toBe("cloud");
    expect(pickMode(undefined, false)).toBe("local");
    expect(pickMode("other", false)).toBe("local");
  });

  it("tries the last port first, and only the app's own ports", () => {
    expect(LOCAL_PORTS[0]).toBe(47615);
    expect(LOCAL_PORTS.at(-1)).toBe(47635);
    const ports = portsToTry(47620);
    expect(ports[0]).toBe(47620);
    expect(new Set(ports)).toEqual(new Set(LOCAL_PORTS));
    expect(portsToTry(8080)).toEqual([...LOCAL_PORTS]);
    expect(portsToTry(undefined)[0]).toBe(47615);
  });

  it("checks the local options", () => {
    expect(localOptions({})).toEqual({ llmUrl: "", llmModel: "", deleteAfterDays: 0 });
    expect(localOptions({ llmUrl: " http://localhost:11434/v1 ", llmModel: "qwen3:8b", deleteAfterDays: 30 })).toEqual({
      llmUrl: "http://localhost:11434/v1",
      llmModel: "qwen3:8b",
      deleteAfterDays: 30,
    });
    expect(localOptions({ deleteAfterDays: 7 })).toBeNull();
    expect(localOptions({ llmUrl: "file:///etc/passwd" })).toBeNull();
    expect(localOptions({ llmUrl: "http://user:pass@localhost:1234" })).toBeNull();
    expect(localOptions({ llmUrl: "not a url" })).toBeNull();
    expect(localOptions({ llmModel: "bad model; rm -rf" })).toBeNull();
    expect(localOptions(null)).toEqual(DEFAULT_LOCAL_OPTIONS);
  });

  it("gives the core's server a local origin, keeps by default and adds the local model only when set", () => {
    const env = localEnv(47615, DEFAULT_LOCAL_OPTIONS, "America/Costa_Rica", "0.1.4");
    expect(env).toMatchObject({ MINUTECA_LOCAL_MODE: "1", MINUTECA_ORIGIN: "http://127.0.0.1:47615", MINUTECA_RETENTION_DAYS: "0", MINUTECA_PROVIDER_AUDIO: "upload", MAIL_PROVIDER: "console" });
    expect(env.MINUTECA_LLM_LOCAL_URL).toBeUndefined();
    const withLlm = localEnv(47616, { llmUrl: "http://localhost:1234/v1", llmModel: "", deleteAfterDays: 30 }, "", "0.1.4");
    expect(withLlm).toMatchObject({ MINUTECA_RETENTION_DAYS: "30", MINUTECA_LLM_LOCAL_URL: "http://localhost:1234/v1", MINUTECA_LLM_LOCAL_MODEL: "llama3.1", MINUTECA_TZ: "America/Costa_Rica" });
  });
});

describe("sending a local meeting to the cloud account (phase 2)", () => {
  const meeting = (over: Partial<LocalMeeting> = {}): LocalMeeting => ({
    id: "m1", title: "Junta", date: "2026-12-09T15:00:00Z", source: "web", status: "done", duration: 60, hasAudio: true, audioType: "audio/webm", audioBytes: 1000,
    speakerNames: { "0": "Ana" }, transcript: { blocks: [] },
    minutesVersions: [{ body: "# M", provider: "local", model: "qwen3:8b", edited: false, createdAt: "2026-12-09T16:00:00.000Z", updatedAt: "2026-12-09T16:00:00.000Z" }],
    ...over,
  });
  const account = { email: "ana@example.org", maxAudioBytes: 95 * 2 ** 20, deleteAudio: false, retentionDays: 30 };
  const fresh = { status: "created", hasAudio: false };

  it("sends the audio and the texts of a transcribed meeting", () => {
    expect(uploadPlan(meeting(), account, fresh)).toEqual({ audio: "send", texts: true });
  });

  it("leaves the audio here when the cloud would not keep it, and sends the texts", () => {
    expect(uploadPlan(meeting({ audioBytes: 200 * 2 ** 20 }), account, fresh)).toEqual({ audio: "too_large", texts: true });
    expect(uploadPlan(meeting(), { ...account, deleteAudio: true }, fresh)).toEqual({ audio: "deleted", texts: true });
    expect(uploadPlan(meeting({ hasAudio: false }), account, fresh)).toEqual({ audio: "none", texts: true });
  });

  it("finishes an upload cut halfway, and refuses one already done", () => {
    expect(uploadPlan(meeting(), account, { status: "uploaded", hasAudio: true })).toEqual({ audio: "there", texts: true });
    expect(uploadPlan(meeting(), account, { status: "done", hasAudio: true })).toBe("already_uploaded");
  });

  it("sends only the audio of a meeting not transcribed yet, so the cloud can transcribe it", () => {
    expect(uploadPlan(meeting({ status: "uploaded", transcript: null }), account, fresh)).toEqual({ audio: "send", texts: false });
    expect(uploadPlan(meeting({ status: "uploaded", transcript: null, audioBytes: 200 * 2 ** 20 }), account, fresh)).toBe("too_large");
    expect(uploadPlan(meeting({ status: "created", transcript: null, hasAudio: false }), account, fresh)).toBe("not_ready");
    expect(uploadPlan(meeting({ status: "transcribing" }), account, fresh)).toBe("not_ready");
  });

  it("sends the transcript, the names and every version of the minutes", () => {
    expect(importBody(meeting())).toEqual({
      transcript: { blocks: [] },
      speakerNames: { "0": "Ana" },
      minutes: [{ body: "# M", provider: "local", model: "qwen3:8b", edited: false, createdAt: "2026-12-09T16:00:00.000Z", updatedAt: "2026-12-09T16:00:00.000Z" }],
    });
  });
});
