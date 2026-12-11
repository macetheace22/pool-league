import { describe, it, expect } from "vitest";
import { TRACK_A_RACK_PRESETS, TRACK_A_RACK_CUSTOM_FIELDS, normalizeTrackARackPreferences, getTrackARackPresetSettings } from "../src/trackARackPreferences";
describe("Track-a-Rack profile preferences", () => {
  it("provides Basic, Standard, and Advanced presets", () => {
    expect(Object.keys(TRACK_A_RACK_PRESETS)).toEqual(["basic","standard","advanced"]);
    expect(getTrackARackPresetSettings("basic").executionType).toBe(false);
    expect(getTrackARackPresetSettings("standard").executionType).toBe(true);
    expect(getTrackARackPresetSettings("advanced").carom).toBe(true);
  });
  it("preserves custom settings and dedicated ball-identification preference", () => {
    const result = normalizeTrackARackPreferences({ tracking_profile:"custom", settings:{executionType:false,carom:true}, ball_identification_enabled:true });
    expect(result.trackingProfile).toBe("custom");
    expect(result.settings.executionType).toBe(false);
    expect(result.settings.carom).toBe(true);
    expect(result.settings.ballIdentification).toBe(true);
  });
  it("falls back safely for unknown profiles and exposes manual rack-result options", () => {
    const result = normalizeTrackARackPreferences({tracking_profile:"unknown",settings:{}});
    expect(result.trackingProfile).toBe("standard");
    expect(result.settings.manualRunout).toBe(true);
    expect(result.settings.manualBreakAndRun).toBe(true);
    expect(TRACK_A_RACK_CUSTOM_FIELDS.some(([key])=>key==="ballIdentification")).toBe(true);
  });
  it("always keeps manual runout and break-and-run options enabled", () => {
    for (const trackingProfile of ["basic", "standard", "advanced", "custom"]) {
      const result = normalizeTrackARackPreferences({ tracking_profile: trackingProfile, settings: { manualRunout: false, manualBreakAndRun: false } });
      expect(result.settings.manualRunout).toBe(true);
      expect(result.settings.manualBreakAndRun).toBe(true);
    }
  });
});
