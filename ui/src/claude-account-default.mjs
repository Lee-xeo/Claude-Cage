// Whether an account can be chosen as the default Code account.
// Matches the backend explicitCodeAccount check and the scheduling selector.
export function canSelectDefaultAccount(profile) {
  return Boolean(profile?.email) && profile.status === "ready" && !profile.code_unlinked;
}

// Per-card "Set as default account" action inside the account settings drawer.
// Returns null when the account is unbound or already the default account.
export function cardDefaultAccountAction(profile, isDefault) {
  if (!profile?.email || isDefault) return null;
  if (canSelectDefaultAccount(profile)) return { disabled: false, reason: "" };
  return { disabled: true, reason: profile.code_unlinked ? "code_unlinked" : "not_ready" };
}
