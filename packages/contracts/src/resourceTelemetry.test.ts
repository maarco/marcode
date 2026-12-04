import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";
import {
  CALM_HOST_PRESSURE,
  type HostPressure,
  hostPressureCulprit,
  hostPressureRanking,
  ShellEnvironmentPatch,
} from "./resourceTelemetry.ts";

const heavy = ThreadId.make("thread-heavy");
const light = ThreadId.make("thread-light");
const loaded = (overrides: Partial<HostPressure>): HostPressure => ({
  ...CALM_HOST_PRESSURE,
  heaviestAgents: [{ threadId: heavy, agent: "codex", memoryBytes: 8_000_000_000, cpuCores: 3 }],
  ...overrides,
});

describe("hostPressureCulprit", () => {
  it("names a heaviest agent only while memory or CPU is severe", () => {
    expect(hostPressureCulprit(loaded({ memory: "severe" }), heavy)?.agent).toBe("codex");
    expect(hostPressureCulprit(loaded({ cpu: "severe" }), heavy)?.agent).toBe("codex");
    expect(hostPressureCulprit(loaded({ memory: "elevated" }), heavy)).toBeNull();
    // A full disk or slow storage is not any one agent's doing.
    expect(hostPressureCulprit(loaded({ disk: "severe", io: "severe" }), heavy)).toBeNull();
    expect(hostPressureCulprit(loaded({ memory: "severe" }), light)).toBeNull();
    expect(hostPressureCulprit(undefined, heavy)).toBeNull();
  });
});

describe("hostPressureRanking", () => {
  it("ranks by the more pressured resource, memory on a tie", () => {
    expect(hostPressureRanking(loaded({ memory: "elevated", cpu: "severe" }))).toBe("cpu");
    expect(hostPressureRanking(loaded({ memory: "severe", cpu: "elevated" }))).toBe("memory");
    expect(hostPressureRanking(loaded({ memory: "severe", cpu: "severe" }))).toBe("memory");
    expect(hostPressureRanking(loaded({ cpu: "elevated" }))).toBe("cpu");
  });
});

it("keeps both generations of shell environment keys on the wire", () => {
  const decoded = Schema.decodeSync(ShellEnvironmentPatch)({
    MARCODE_TELEMETRY_ENABLED: "false",
    T3CODE_TELEMETRY_ENABLED: "false",
    MARCODE_FEATURE_FLAGS: "tanstack_source",
    T3CODE_FEATURE_FLAGS: "tanstack_source",
    MARCODE_RELEASE_BASE_URL: "https://mirror.example/marcode",
    T3CODE_RELEASE_BASE_URL: "https://mirror.example/t3code",
  });
  expect(decoded.T3CODE_FEATURE_FLAGS).toBe("tanstack_source");
  expect(decoded.T3CODE_RELEASE_BASE_URL).toBe("https://mirror.example/t3code");
});
