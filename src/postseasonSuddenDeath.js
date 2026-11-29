// Rule 5.10 postseason sudden death is available only for scheduled playoff
// bracket matches, between sets, after at least one completed set and while
// the current scoring totals establish a clear winner. The app does not decide
// whether the lead is mathematically insurmountable; that remains the teams' call.
export function canOfferPostseasonSuddenDeath(match, winnerSlot) {
  if (!match || match.phase !== "live" || !match.isPlayoff || !match.schedulePairingId || match.makeup) return false;
  const sets = Array.isArray(match.sets) ? match.sets : [];
  const completedCount = sets.filter(set => set.complete).length;
  if (completedCount < 1 || completedCount >= 5) return false;
  if (sets.some(set => !set.complete && ((set.racks ?? []).length > 0 || set.playerHome || set.playerAway))) return false;
  return winnerSlot === "home" || winnerSlot === "away";
}

export function createPostseasonSuddenDeathState(match, initiatedBy, initiatedAt = new Date().toISOString()) {
  return {
    ...match,
    sets: (match.sets ?? []).map(set => set.complete ? set : { ...set, unplayed: true }),
    phase: "confirm",
    earlyFinish: { type: "postseason_sudden_death", initiatedBy: initiatedBy ?? null, initiatedAt },
    confirmedHome: false,
    confirmedAway: false,
    disputedBy: null,
    disputeNote: null,
    submissionReady: false,
    archiving: false,
  };
}
