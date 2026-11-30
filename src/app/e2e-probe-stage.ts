// SPDX-License-Identifier: MIT
// The probe's handshake stages, apart from the probe route so the wdio driver can import them
// without pulling in React or the viewer.

/** The handshake stages in the order a probe passes them. */
export type ProbeStage = "frame" | "ready" | "visibility" | "read" | "done";

/** The first stage `results` still lacks, or `done`: where a stalled probe stopped. */
export function probeStage(results: Record<string, string>): ProbeStage {
  if (!results.frame) return "frame";
  if (!results.ready) return "ready";
  if (results.visibility?.split(",").at(-1) !== "true") return "visibility";
  if (!("read" in results)) return "read";
  return "done";
}
