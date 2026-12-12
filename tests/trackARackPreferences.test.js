import { describe, it, expect } from "vitest";
import { TRACK_A_RACK_PRESETS, TRACK_A_RACK_CUSTOM_FIELDS, normalizeTrackARackPreferences, getTrackARackPresetSettings } from "../src/trackARackPreferences";
describe("Track-a-Rack profile preferences", () => {
  it("provides Basic, Standard, and Advanced presets", () => {
    expect(Object.keys(TRACK_A_RACK_PRESETS)).toEqual(["basic","standard","advanced"]);
    expect(getTrackARackPresetSettings("basic").executionType).toBe(false);
    expect(getTrackARackPresetSettings("standard").executionType).toBe(true);
    expect(getTrackARackPresetSettings("advanced").executionType).toBe(true);
  });
  it("preserves custom settings and dedicated ball-identification preference", () => {
    const result = normalizeTrackARackPreferences({ tracking_profile:"custom", settings:{executionType:false,carom:true,safetyDetails:true}, ball_identification_enabled:true });
    expect(result.trackingProfile).toBe("custom");
    expect(result.settings.executionType).toBe(false);
    expect(result.settings.carom).toBeUndefined();
    expect(result.settings.distance).toBe(true);
    expect(result.settings.ballIdentification).toBe(true);
  });
  it("falls back safely and removes legacy non-configurable settings", () => {
    const result = normalizeTrackARackPreferences({tracking_profile:"unknown",settings:{}});
    expect(result.trackingProfile).toBe("standard");
    expect(result.settings.manualRunout).toBeUndefined();
    expect(result.settings.manualBreakAndRun).toBeUndefined();
    expect(TRACK_A_RACK_CUSTOM_FIELDS.some(([key])=>key==="ballIdentification")).toBe(true);
  });
  it("keeps manual rack-result actions out of configurable profile fields", () => {
    expect(TRACK_A_RACK_CUSTOM_FIELDS.some(([key])=>key==="manualRunout" || key==="manualBreakAndRun")).toBe(false);
  });
});
