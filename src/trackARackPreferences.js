export const TRACK_A_RACK_PRESETS = {
  basic: {
    label: "Basic",
    description: "Core outcomes and essential rack results, with minimal extra shot detail.",
    settings: { shotIntent:false, executionType:false, distance:false, cutDirection:false, carom:false, safetyDetails:false, ballIdentification:false, manualRunout:true, manualBreakAndRun:true },
  },
  standard: {
    label: "Standard",
    description: "Adds shot intent, execution type, distance, and safety detail.",
    settings: { shotIntent:true, executionType:true, distance:true, cutDirection:false, carom:false, safetyDetails:true, ballIdentification:false, manualRunout:true, manualBreakAndRun:true },
  },
  advanced: {
    label: "Advanced",
    description: "Captures all available optional shot and ball detail.",
    settings: { shotIntent:true, executionType:true, distance:true, cutDirection:true, carom:true, safetyDetails:true, ballIdentification:true, manualRunout:true, manualBreakAndRun:true },
  },
};
export const TRACK_A_RACK_CUSTOM_FIELDS = [
  ["shotIntent","Shot intent"],["executionType","Execution type"],["distance","Shot distance"],
  ["cutDirection","Cut direction"],["carom","Carom"],["safetyDetails","Safety distance and outcome"],
  ["ballIdentification","Identify pocketed balls individually"],["manualRunout","Manual runout entry"],
  ["manualBreakAndRun","Manual break-and-run entry"],
];
export function normalizeTrackARackPreferences(row) {
  const profile = row?.tracking_profile === "custom" || TRACK_A_RACK_PRESETS[row?.tracking_profile] ? row.tracking_profile : "standard";
  const settings = { ...(TRACK_A_RACK_PRESETS[profile]?.settings ?? TRACK_A_RACK_PRESETS.standard.settings), ...(row?.settings ?? {}) };
  settings.ballIdentification = row?.ball_identification_enabled ?? settings.ballIdentification ?? false;
  settings.manualRunout = true;
  settings.manualBreakAndRun = true;
  return { trackingProfile: profile, settings };
}
export function getTrackARackPresetSettings(profile) {
  return { ...(TRACK_A_RACK_PRESETS[profile] ?? TRACK_A_RACK_PRESETS.standard).settings };
}
