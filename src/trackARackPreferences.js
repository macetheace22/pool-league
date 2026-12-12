export const TRACK_A_RACK_PRESETS = {
  basic: {
    label: "Basic",
    description: "Core outcomes and essential rack results, with minimal extra shot detail.",
    settings: { shotIntent:false, executionType:false, distance:false, cutDirection:false,   ballIdentification:false,   },
  },
  standard: {
    label: "Standard",
    description: "Adds shot intent, execution type, and distance.",
    settings: { shotIntent:true, executionType:true, distance:true, cutDirection:false,   ballIdentification:false,   },
  },
  advanced: {
    label: "Advanced",
    description: "Captures all available optional shot and ball detail.",
    settings: { shotIntent:true, executionType:true, distance:true, cutDirection:true,   ballIdentification:true,   },
  },
};
export const TRACK_A_RACK_CUSTOM_FIELDS = [
  ["shotIntent","Shot intent"],["executionType","Execution type"],["distance","Shot distance"],
  ["cutDirection","Cut direction"],
  ["ballIdentification","Identify pocketed balls individually"],
];
export function normalizeTrackARackPreferences(row) {
  const profile = row?.tracking_profile === "custom" || TRACK_A_RACK_PRESETS[row?.tracking_profile] ? row.tracking_profile : "standard";
  const settings = { ...(TRACK_A_RACK_PRESETS[profile]?.settings ?? TRACK_A_RACK_PRESETS.standard.settings), ...(row?.settings ?? {}) };
  settings.ballIdentification = row?.ball_identification_enabled ?? settings.ballIdentification ?? false;
  // Migrate older preference shapes into the unified controls.
  if (!Object.prototype.hasOwnProperty.call(row?.settings ?? {}, "distance")) settings.distance = !!settings.safetyDetails;
  if (!Object.prototype.hasOwnProperty.call(row?.settings ?? {}, "executionType")) settings.executionType = !!settings.carom;
  delete settings.safetyDetails;
  delete settings.carom;
  delete settings.manualRunout;
  delete settings.manualBreakAndRun;
  return { trackingProfile: profile, settings };
}
export function getTrackARackPresetSettings(profile) {
  return { ...(TRACK_A_RACK_PRESETS[profile] ?? TRACK_A_RACK_PRESETS.standard).settings };
}
