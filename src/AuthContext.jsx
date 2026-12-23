import { createContext, useContext, useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { Eye, EyeOff, ChevronRight, Check, AlertCircle } from "lucide-react";
import { supabase } from "./supabaseClient";
import * as db from "./db";
import { useAppDialog } from "./AppDialog";

const ROLES = {
  manager:    { label: "League Manager" },
  captain:    { label: "Team Captain" },
  player:     { label: "Player" },
};

const AuthContext = createContext(null);
export function useAuth() {
  return useContext(AuthContext);
}

const managerProfileStorageKey = "iba-manager-impersonation-profile";
const managerSessionStorageKey = "iba-manager-impersonation-session";
const legacyManagerAuthStorageKey = "iba-manager-impersonation-auth";

function readManagerSessionBackup() {
  try {
    const backup = JSON.parse(localStorage.getItem(managerSessionStorageKey) || "null");
    if (!backup?.access_token || !backup?.refresh_token || !backup?.user?.id) return null;
    return backup;
  } catch {
    return null;
  }
}

const impersonationBannerCss = `
.impersonation-banner{position:fixed;z-index:2000;top:calc(66px + env(safe-area-inset-top, 0px));left:10px;right:10px;max-width:460px;margin:0 auto;padding:8px 10px;border:1px solid #2E2E2E;border-left:3px solid #5FCF9E;border-radius:10px;background:#141414;box-shadow:0 5px 20px rgba(0,0,0,.35);display:flex;align-items:center;gap:9px;color:#FFF;font-family:'Archivo',sans-serif;}
.impersonation-banner--readonly{border-left-color:#6FA8DC;}
.impersonation-banner--update{border-left-color:#F2C14E;}
.impersonation-banner__copy{flex:1;min-width:0;font-size:11px;line-height:1.4;font-weight:700;color:#E0E0E0;}
 .impersonation-banner__exit{flex:0 0 auto;min-width:54px;justify-content:center;height:36px;padding:0 12px;border-radius:9px;background:#1C1C1C;color:#E0E0E0;border:1.5px solid #3A3A3A;font-family:'Archivo',sans-serif;font-size:12px;font-weight:700;cursor:pointer;}
@media(max-width:380px){.impersonation-banner{left:7px;right:7px;padding:7px 8px;gap:6px}.impersonation-banner__copy{font-size:10px}}
`;

function decodeJwtClaims(token) {
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(payload));
  } catch {
    return {};
  }
}

export function AuthProvider({ children }) {
  const navigate = useNavigate();
  const { showAlert, showConfirm } = useAppDialog();
  const [authLoading, setAuthLoading] = useState(true);
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [previewProfile, setPreviewProfile] = useState(null);
  const [managerProfile, setManagerProfile] = useState(null);
  const [impersonationMode, setImpersonationMode] = useState(null);
  const impersonationTransitionRef = useRef(false);
  const authEventVersionRef = useRef(0);
  const preserveImpersonationOnSignOutRef = useRef(false);
  const pendingIbaClaimRef = useRef("");

  const showImpersonationAlert = (message) => {
    void showAlert(message, { title: "Impersonation Notice" });
  };

  const showImpersonationConfirm = (message) => showConfirm(message, {
    title: "Confirm Impersonation",
    confirmLabel: "Continue",
  });

  const clearManagerBackup = async () => {
    localStorage.removeItem(managerSessionStorageKey);
    localStorage.removeItem(legacyManagerAuthStorageKey);
    localStorage.removeItem(managerProfileStorageKey);
  };

  const restoreManagerSession = async ({ goToAccess = true } = {}) => {
    const backupSession = readManagerSessionBackup();
    if (!backupSession) {
      showImpersonationAlert("The original manager session is unavailable. Sign out and sign back in to continue.");
      return false;
    }
    const { error } = await supabase.auth.setSession({
      access_token: backupSession.access_token,
      refresh_token: backupSession.refresh_token,
    });
    if (error) {
      showImpersonationAlert("We couldn’t restore your manager account. Please sign out and sign back in before trying again.");
      return false;
    }
    const { data: restoredData, error: restoredError } = await supabase.auth.getSession();
    if (restoredError || restoredData.session?.user?.id !== backupSession.user.id) {
      showImpersonationAlert("We couldn’t confirm your manager account was restored. Please try Exit again.");
      return false;
    }
    await clearManagerBackup();
    setPreviewProfile(null);
    setManagerProfile(null);
    setImpersonationMode(null);
    if (goToAccess) navigate("/access");
    return true;
  };

  const startMimic = async (targetProfile, mode = "read_only") => {
    if (impersonationTransitionRef.current || previewProfile || managerProfile || profile?.role !== "manager" || !targetProfile?.id ||
        targetProfile.id === profile.id || !targetProfile.is_active ||
        !["read_only", "update"].includes(mode)) return false;

    impersonationTransitionRef.current = true;
    let stage = "confirmation";
    try {
      const targetName = [targetProfile.first_name, targetProfile.last_name].filter(Boolean).join(" ") ||
        targetProfile.username || "this user";
      const confirmed = await showImpersonationConfirm(
        mode === "read_only"
          ? `You’re about to view ${targetName}’s account. You can look around, but you won’t be able to make changes.`
          : `You’re about to view ${targetName}’s account as them. Any changes you save will affect their account.`
      );
      if (!confirmed) return false;

      stage = "reading the manager session";
      let { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !sessionData.session) {
        stage = "refreshing the manager session";
        const refreshed = await supabase.auth.refreshSession();
        sessionData = refreshed.data;
        sessionError = refreshed.error;
      }
      if (sessionError || !sessionData?.session) throw sessionError || new Error("Your manager session is unavailable. Sign in again and retry.");
      stage = "saving the manager-session backup";
      if (!sessionData.session.access_token || !sessionData.session.refresh_token || !sessionData.session.user?.id) {
        throw new Error("The manager session is incomplete. Sign out and sign back in before retrying.");
      }
      // Keep an inert copy of the manager session outside Supabase Auth's managed
      // session lifecycle. A second GoTrueClient can race initialization or token
      // validation while the primary client is in the middle of an auth transition.
      localStorage.setItem(managerSessionStorageKey, JSON.stringify(sessionData.session));
      stage = "saving the manager profile backup";
      localStorage.setItem(managerProfileStorageKey, JSON.stringify(profile));

      stage = "calling the manager-impersonate service";
      const { data, error } = await supabase.functions.invoke("manager-impersonate", {
        body: { targetUserId: targetProfile.id, mode },
      });
      if (error || !data?.token_hash) throw error || new Error("The impersonation service did not return a sign-in token.");

      stage = "verifying the target user's sign-in token";
      const { data: targetSessionData, error: verifyError } = await supabase.auth.verifyOtp({
        token_hash: data.token_hash,
        type: "magiclink",
      });
      if (verifyError) throw verifyError;

      stage = "validating the protected impersonation claims";
      const claims = decodeJwtClaims(targetSessionData?.session?.access_token || "");
      if (claims.manager_impersonator_id !== sessionData.session.user.id ||
          claims.manager_impersonation_mode !== mode ||
          !claims.manager_impersonation_session_id) {
        throw new Error("The protected impersonation claims were not issued. Confirm the Supabase Auth access-token hook is enabled before trying again.");
      }

      stage = "activating the impersonation preview";
      // Auth has already switched to the target account. Update the effective
      // profile and session in the same transition so screens never render
      // with the manager's old profile against the target user's auth.uid().
      setSession(targetSessionData.session);
      setProfile({ ...targetProfile });
      setManagerProfile(profile);
      setPreviewProfile({ ...targetProfile });
      setImpersonationMode(mode);
      navigate("/");
      return true;
    } catch (error) {
      let restoreNote = "";
      try {
        const restored = await restoreManagerSession({ goToAccess: false });
        if (!restored) restoreNote = "\\nThe manager-session restore did not complete; the backup was not confirmed as restored.";
      } catch (restoreError) {
        restoreNote = "\\nManager-session restore also failed: " + (restoreError?.message || "Unknown restore error.");
      }
      console.error("Unable to start manager impersonation:", { stage, error, restoreNote });
      showImpersonationAlert(
        restored
          ? "We couldn’t start the player view. Your manager account is still active. Please try again."
          : "We couldn’t start the player view, and we couldn’t confirm your manager account was restored. Please sign out and sign back in before trying again."
      );
      return false;
    } finally {
      impersonationTransitionRef.current = false;
    }
  };

  const stopMimic = async () => {
    if (impersonationTransitionRef.current) return false;
    impersonationTransitionRef.current = true;
    try {
      const { error: auditError } = await supabase.functions.invoke("manager-impersonate", {
        body: { action: "end" },
      });
      const restored = await restoreManagerSession();
      if (restored && auditError) {
        showImpersonationAlert("You’re back in your manager account, but we couldn’t record the exit from player view.");
      }
      return restored;
    } finally {
      impersonationTransitionRef.current = false;
    }
  };

  useEffect(() => {
    let active = true;
    const initialize = async () => {
      const { data } = await supabase.auth.getSession();
      if (!active) return;
      const currentSession = data.session;
      setSession(currentSession);

      if (currentSession) {
        const claims = decodeJwtClaims(currentSession.access_token || "");
        const isImpersonation = typeof claims.manager_impersonator_id === "string" &&
          typeof claims.manager_impersonation_session_id === "string" &&
          ["read_only", "update"].includes(claims.manager_impersonation_mode);

        if (isImpersonation) {
          const managerBackup = readManagerSessionBackup();
          if (!managerBackup || managerBackup.user.id !== claims.manager_impersonator_id) {
            await supabase.auth.signOut({ scope: "local" });
            await clearManagerBackup();
            if (active) setSession(null);
          } else {
            let savedManagerProfile = null;
            try { savedManagerProfile = JSON.parse(localStorage.getItem(managerProfileStorageKey) || "null"); } catch {}
            if (active) {
              setManagerProfile(savedManagerProfile);
              setImpersonationMode(claims.manager_impersonation_mode);
            }
            const targetProfile = await db.getProfile(currentSession.user.id);
            if (active) {
              setProfile(targetProfile);
              setPreviewProfile(targetProfile);
            }
          }
        } else {
          const p = await db.getProfile(currentSession.user.id);
          if (active) setProfile(p);
        }
      } else {
        if (active) setProfile(null);
      }
      if (active) setAuthLoading(false);
    };

    initialize();
    const { data: sub } = supabase.auth.onAuthStateChange((_event, sess) => {
      if (!active) return;
      setSession(sess);
      if (!sess) {
        setProfile(null);
        if (!preserveImpersonationOnSignOutRef.current) {
          setPreviewProfile(null);
          setManagerProfile(null);
          setImpersonationMode(null);
        }
        return;
      }

      // Auth transitions can arrive back-to-back during impersonation start/exit.
      // Profile lookup is asynchronous, so an older event can otherwise finish
      // after the newer manager event and incorrectly restore previewProfile.
      const eventVersion = ++authEventVersionRef.current;
      const claims = decodeJwtClaims(sess.access_token || "");
      const isImpersonation = typeof claims.manager_impersonator_id === "string" &&
        typeof claims.manager_impersonation_session_id === "string" &&
        ["read_only", "update"].includes(claims.manager_impersonation_mode);

      // Clear impersonation state immediately when the new auth session is the
      // manager session. Do not leave stale previewProfile/managerProfile state
      // in place while the asynchronous profile lookup is pending.
      if (!isImpersonation) {
        setPreviewProfile(null);
        setManagerProfile(null);
        setImpersonationMode(null);
      }

      setTimeout(async () => {
        try {
          const p = await db.getProfile(sess.user.id);
          if (!active || eventVersion !== authEventVersionRef.current) return;
          setProfile(p);
          if (isImpersonation) {
            setPreviewProfile(p);
            setImpersonationMode(claims.manager_impersonation_mode);
          } else {
            setPreviewProfile(null);
            setManagerProfile(null);
            setImpersonationMode(null);
          }
        } catch (error) {
          console.error("Unable to refresh profile after auth change:", error);
        }
      }, 0);
    });
    return () => { active = false; sub.subscription.unsubscribe(); };
  }, []);

  // A registration-supplied IBA Player Number must be claimed after the
  // authenticated profile exists, whether or not profile-name completion is
  // needed. Email-confirmation signups reach this effect on their first login.
  useEffect(() => {
    if (!session?.user?.id || !profile?.id || profile.id !== session.user.id ||
        !String(profile.first_name ?? "").trim() || !String(profile.last_name ?? "").trim()) return;
    const claims = decodeJwtClaims(session.access_token || "");
    if (claims.manager_impersonator_id) return;
    const playerNum = String(session.user.user_metadata?.iba_player_num ?? "").trim();
    if (!/^[0-9]+$/.test(playerNum)) return;
    const claimKey = `${session.user.id}:${playerNum}`;
    if (pendingIbaClaimRef.current === claimKey) return;
    pendingIbaClaimRef.current = claimKey;
    let active = true;
    (async () => {
      const result = await db.claimOwnIbaPlayerNumber(playerNum);
      if (!active) return;
      await supabase.auth.updateUser({ data: { iba_player_num: null } });
      const refreshedProfile = await db.getProfile(session.user.id);
      if (active && refreshedProfile) setProfile(refreshedProfile);
      if (!result?.ok && active) {
        const messages = {
          not_found: "Your account is ready, but that IBA Player Number wasn’t found. You can connect your league identity later in Profile → Identity & Connections.",
          already_claimed: "Your account is ready, but that IBA Player Number is already connected to another account. Contact your league manager if this is an error.",
          already_linked: "Your account is ready, but that IBA Player Number is already linked to another account. Contact your league manager if this is an error.",
          name_mismatch: "Your account is ready, but your name doesn’t match the official IBA roster. Check your name, then connect your IBA Player Number from Profile → Identity & Connections.",
        };
        await showAlert(messages[result?.reason] || "Your account is ready, but we couldn’t connect your IBA Player Number. You can try again from Profile → Identity & Connections.", { title: "IBA Player Number" });
      }
    })().catch(error => {
      console.error("Unable to claim registration IBA Player Number:", error);
    });
    return () => { active = false; };
  }, [session?.user?.id, profile?.id, profile?.first_name, profile?.last_name]);

  const logout = async () => {
    if (previewProfile) {
      // Signing out the impersonated user returns to their sign-in screen, but
      // keeps the manager backup and Exit control available until impersonation
      // is explicitly ended.
      preserveImpersonationOnSignOutRef.current = true;
      await supabase.auth.signOut();
      navigate("/");
      return;
    }
    await clearManagerBackup();
    setPreviewProfile(null);
    setManagerProfile(null);
    setImpersonationMode(null);
    await supabase.auth.signOut();
    navigate("/");
  };

  const renderImpersonationBanner = () => previewProfile ? (
    <>
      <style>{impersonationBannerCss}</style>
      <div className={`impersonation-banner impersonation-banner--${impersonationMode === "read_only" ? "readonly" : "update"}`}>
        <span className="impersonation-banner__copy">
          Viewing as {previewProfile.first_name || previewProfile.username} — {impersonationMode === "read_only" ? "changes are disabled" : "changes you save will affect their account"}
        </span>
        <button type="button" className="impersonation-dialog__button impersonation-dialog__button--secondary impersonation-banner__exit" onClick={stopMimic}>Exit</button>
      </div>
    </>
  ) : null;

  const refreshProfile = async () => {
    if (!session) return;
    const p = await db.getProfile(session.user.id);
    setProfile(p);
  };

  if (authLoading) {
    return <div className="iba-auth"><style>{css}</style><Loader /></div>;
  }

  if (!session) {
    return (
      <>
        <div className="iba-auth">
          <style>{css}</style>
          <AuthHeader />
          <AuthScreens />
        </div>
        {renderImpersonationBanner()}
      </>
    );
  }

  if (!profile) {
    return <div className="iba-auth"><style>{css}</style><div className="auth-empty">Setting up your account…</div></div>;
  }

  if (!profile.is_active) {
    return <div className="iba-auth"><style>{css}</style><div className="auth-empty">Your account has been deactivated. Contact your league manager.</div></div>;
  }

  if (!String(profile.first_name ?? "").trim() || !String(profile.last_name ?? "").trim()) {
    return (
      <>
        <div className="iba-auth">
          <style>{css}</style>
          <AuthHeader />
          <CompleteProfileName profile={profile} onSaved={setProfile} />
        </div>
        {renderImpersonationBanner()}
      </>
    );
  }

  const effectiveProfile = profile;
  return (
    <AuthContext.Provider value={{
      session, profile: effectiveProfile, realProfile: managerProfile ?? profile, previewProfile,
      isMimicking: !!previewProfile, impersonationMode, startMimic, stopMimic, logout, refreshProfile,
    }}>
      <div className={previewProfile ? "mimic-preview-mode" : undefined}>
        {children}
      </div>

      {renderImpersonationBanner()}
    </AuthContext.Provider>
  );
}

function CompleteProfileName({ profile, onSaved }) {
  const { showAlert } = useAppDialog();
  const [firstName, setFirstName] = useState(String(profile.first_name ?? ""));
  const [lastName, setLastName] = useState(String(profile.last_name ?? ""));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const first = firstName.trim();
    const last = lastName.trim();
    if (!first || !last) {
      setError("Enter both your first and last name to continue.");
      return;
    }
    setSaving(true);
    setError("");
    const result = await db.updateOwnFullName(profile.id, first, last);
    setSaving(false);
    if (!result?.ok) {
      setError(result?.message || "We couldn’t save your name. Please try again.");
      return;
    }
    onSaved({ ...profile, first_name: first, last_name: last });
  };

  return (
    <div className="auth-screen">
      <div className="auth-screen__icon" aria-hidden="true" />
      <div className="auth-screen__title">Finish Setting Up Your Profile</div>
      <div className="auth-screen__sub">Please enter your first and last name to continue using the IBA Pool League App.</div>
      <div className="auth-method-card auth-email-card" style={{width:"100%"}}>
        <div className="field">
          <Label>First Name</Label>
          <input className="input" value={firstName} onChange={event => setFirstName(event.target.value)} autoComplete="given-name" />
        </div>
        <div className="field">
          <Label>Last Name</Label>
          <input className="input" value={lastName} onChange={event => setLastName(event.target.value)} autoComplete="family-name" />
        </div>
        {error && <ErrorMsg>{error}</ErrorMsg>}
        <button type="button" className="btn-primary" onClick={save} disabled={saving || !firstName.trim() || !lastName.trim()}>
          {saving ? "Saving…" : "Save and Continue"}
        </button>
      </div>
    </div>
  );
}

function PoolBallMark({ size = 28 }) {
  return (
    <svg className="auth-pool-ball" width={size} height={size} viewBox="0 0 64 64" aria-label="Pool 8-ball" role="img">
      <defs>
        <radialGradient id="authBallShade" cx="27%" cy="20%" r="78%">
          <stop offset="0%" stopColor="#686868" />
          <stop offset="38%" stopColor="#252525" />
          <stop offset="78%" stopColor="#080808" />
          <stop offset="100%" stopColor="#000000" />
        </radialGradient>
        <linearGradient id="authBallRim" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#A7F3D0" />
          <stop offset="50%" stopColor="#5FCF9E" />
          <stop offset="100%" stopColor="#176B4A" />
        </linearGradient>
      </defs>
      <circle cx="32" cy="32" r="29" fill="url(#authBallRim)" />
      <circle cx="32" cy="32" r="26.5" fill="url(#authBallShade)" />
      <ellipse cx="22" cy="15" rx="10" ry="5" fill="#FFFFFF" opacity=".13" transform="rotate(-28 22 15)" />
      <circle cx="32" cy="32" r="13.2" fill="#F8F7F2" />
      <text x="32" y="38" textAnchor="middle" fontFamily="Arial, sans-serif" fontSize="18" fontWeight="900" fill="#111111">8</text>
    </svg>
  );
}

function AuthHeader() {
  return (
    <div className="auth-header">
      <PoolBallMark size={30} />
      <div className="auth-header__title">IBA Pool App</div>
    </div>
  );
}

function AuthScreens() {
  const [screen, setScreen] = useState("login"); // "login" | "register"
  return screen === "login"
    ? <LoginScreen onRegister={() => setScreen("register")} />
    : <RegisterScreen onBack={() => setScreen("login")} />;
}

function LoginScreen({ onRegister }) {
  const [email, setEmail]     = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw]   = useState(false);
  const [error, setError]     = useState("");
  const [loading, setLoading] = useState(false);

  const handleLogin = async () => {
    setError(""); setLoading(true);
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setLoading(false);
    if (error) setError(error.message);
  };

  const handleGoogle = async () => {
    setError("");
    const ok = await db.signInWithGoogle(`${window.location.origin}/`);
    if (!ok) setError("Could not start Google sign-in.");
    // On success the browser navigates away to Google, so nothing further happens here.
  };

  return (
    <div className="auth-screen">
      <div className="auth-screen__icon" aria-hidden="true" />
      <div className="auth-screen__title">Welcome to the IBA Pool League App</div>
      <div className="auth-screen__sub">Please sign in or register using the options below.</div>
      <div className="auth-screen__spacer" />
      <div className="auth-method-card auth-google-card">
        <div className="auth-method-card__title">Sign in with Google</div>
        <div className="auth-method-card__copy">Use your Google account to sign in securely.</div>
        <button className="btn-secondary" onClick={handleGoogle} style={{display:"flex",alignItems:"center",justifyContent:"center",gap:8}}>
          <GoogleIcon size={15}/> Continue with Google
        </button>
      </div>
      <div className="auth-method-divider">
        <div/><span>OR</span><div/>
      </div>
      <div className="auth-method-card auth-email-card">
        <div className="auth-method-card__title">Sign in with email</div>
        <div className="field"><Label>Email</Label>
          <input className="input" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com" autoCapitalize="none" />
        </div>
        <div className="field"><Label>Password</Label>
          <div className="input-wrap">
            <input className="input" type={showPw ? "text" : "password"} value={password}
              onChange={e => setPassword(e.target.value)} onKeyDown={e => e.key === "Enter" && handleLogin()} placeholder="Password" />
            <button className="input-eye" onClick={() => setShowPw(v => !v)}>{showPw ? <EyeOff size={14}/> : <Eye size={14}/>}</button>
          </div>
        </div>
        {error && <ErrorMsg>{error}</ErrorMsg>}
        <button className="btn-primary" onClick={handleLogin} disabled={!email.trim() || !password || loading}>{loading ? "Signing in…" : "Sign In"}</button>
      </div>
      <div className="auth-method-card auth-register-prompt">
        <div className="auth-method-card__title">New to the IBA Pool App?</div>
        <div className="auth-method-card__copy">Create one account for practice and IBA league features.</div>
        <button className="btn-primary" onClick={onRegister}>Create a New Account</button>
      </div>
    </div>
  );
}

function RegisterScreen({ onBack }) {
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [username, setUsername] = useState("");
  const [phone, setPhone] = useState("");
  const [playerNum, setPlayerNum] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);

  const handleRegister = async () => {
    setError("");
    if (!firstName.trim() || !lastName.trim()) { setError("First and last name are required."); return; }
    if (!username.trim()) { setError("Username required."); return; }
    if (phone.trim() && phone.replace(/\\D/g, "").length < 10) { setError("Enter a valid phone number."); return; }
    if (playerNum.trim() && !/^[0-9]+$/.test(playerNum.trim())) { setError("Enter a numeric IBA Player Number, or leave it blank."); return; }
    if (!email.trim()) { setError("Email required."); return; }
    if (password.length < 6) { setError("Password must be 6+ characters."); return; }
    if (password !== password2) { setError("Passwords don't match."); return; }

    setLoading(true);
    const taken = await db.isUsernameTaken(username.trim());
    if (taken) { setLoading(false); setError("Username taken."); return; }

    const { data, error: signupError } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: {
        data: {
          practice_only_signup: true,
          first_name: firstName.trim(),
          last_name: lastName.trim(),
          username: username.trim(),
          phone_number: phone.trim(),
          iba_player_num: playerNum.trim(),
        },
      },
    });
    if (signupError) {
      setLoading(false);
      setError(signupError.message);
      return;
    }


    setLoading(false);
    setError("");
    setNotice(playerNum.trim()
      ? "Account created. After email confirmation, finish your profile name and we’ll connect your IBA Player Number."
      : "Account created. Check your email to confirm, then sign in.");
  };

  return (
    <div className="auth-screen">
      <button className="btn-back" onClick={onBack}><ChevronRight size={14} style={{transform:"rotate(180deg)"}} /> Back</button>
      <div className="auth-screen__title" style={{fontSize:22}}>Create Your Account</div>
      <div className="auth-register-hint">Create one account for Practice and IBA league matches. Your IBA Player Number is optional, but adding it helps connect your official league identity.</div>
      {notice && <div className="code-verified-badge"><Check size={13}/> {notice}</div>}
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
        <div className="field"><Label>First Name</Label><input className="input" value={firstName} onChange={e => setFirstName(e.target.value)} placeholder="First name" autoComplete="given-name" /></div>
        <div className="field"><Label>Last Name</Label><input className="input" value={lastName} onChange={e => setLastName(e.target.value)} placeholder="Last name" autoComplete="family-name" /></div>
      </div>
      <div className="field"><Label>Username</Label>
        <input className="input" value={username} onChange={e => setUsername(e.target.value)} placeholder="Choose a username" autoCapitalize="none" autoComplete="username" />
      </div>
      <div className="field"><Label>IBA Player Number (optional)</Label>
        <input className="input" type="text" inputMode="numeric" pattern="[0-9]*" value={playerNum} onChange={e => setPlayerNum(e.target.value.replace(/[^0-9]/g, ""))} placeholder="Enter your IBA Player Number" />
      </div>
      <div className="field"><Label>Email</Label>
        <input className="input" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com" autoCapitalize="none" autoComplete="email" />
      </div>
      <div className="field"><Label>Password (6+ characters)</Label>
        <div className="input-wrap">
          <input className="input" type={showPw ? "text" : "password"} value={password} onChange={e => setPassword(e.target.value)} placeholder="Choose a password" autoComplete="new-password" />
          <button className="input-eye" onClick={() => setShowPw(v => !v)}>{showPw ? <EyeOff size={14}/> : <Eye size={14}/>}</button>
        </div>
      </div>
      <div className="field"><Label>Confirm Password</Label>
        <input className="input" type="password" value={password2} onChange={e => setPassword2(e.target.value)} placeholder="Repeat password" autoComplete="new-password" />
      </div>
      <div className="field"><Label>Phone Number (optional)</Label>
        <input className="input" type="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="(555) 555-5555" autoComplete="tel" />
      </div>
      {error && <ErrorMsg>{error}</ErrorMsg>}
      <button className="btn-primary" onClick={handleRegister} disabled={!firstName.trim() || !lastName.trim() || !username.trim() || !email.trim() || !password || !password2 || loading}>{loading ? "Creating…" : "Create Account"}</button>
    </div>
  );
}

function GoogleIcon({ size = 15 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3c-1.6 4.7-6.1 8-11.3 8-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.1 8 3.1l5.7-5.7C34.5 6.1 29.6 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.2-.1-2.4-.4-3.5z"/>
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.6 15.9 18.9 13 24 13c3.1 0 5.9 1.1 8 3.1l5.7-5.7C34.5 6.1 29.6 4 24 4 16.3 4 9.6 8.3 6.3 14.7z"/>
      <path fill="#4CAF50" d="M24 44c5.5 0 10.4-2.1 14.1-5.6l-6.5-5.5C29.4 34.6 26.9 35.5 24 35.5c-5.2 0-9.6-3.3-11.3-8l-6.6 5.1C9.5 39.6 16.2 44 24 44z"/>
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.3-2.2 4.3-4.1 5.8l6.5 5.5C39.9 37.5 44 31.7 44 24c0-1.2-.1-2.4-.4-3.5z"/>
    </svg>
  );
}

function Label({ children }) { return <div className="form-label">{children}</div>; }
function ErrorMsg({ children }) { return <div className="error-msg"><span>⚠</span> {children}</div>; }
function Loader() { return <div className="auth-loader">Loading…</div>; }

const css = `
@import url('https://fonts.googleapis.com/css2?family=Archivo+Black&family=Archivo:wght@400;500;600;700&family=JetBrains+Mono:wght@500;700&display=swap');
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0;}
html,body{width:100%;overflow-x:hidden;}
.iba-auth{font-family:'Archivo',sans-serif;background:#0E0E0E;min-height:100vh;width:100%;max-width:480px;margin:0 auto;color:#FFF;}
.auth-loader{display:flex;align-items:center;justify-content:center;min-height:100vh;color:#9A9A9A;font-size:13px;}
.auth-empty{padding:40px 24px;text-align:center;color:#9A9A9A;font-size:13px;}
.auth-header{display:flex;align-items:center;gap:10px;background:#0B3D2E;background-image:radial-gradient(circle at 50% 0%,#0F4A37 0%,#0B3D2E 70%);padding:14px 16px;}
.auth-pool-ball{display:block;flex-shrink:0;filter:drop-shadow(0 2px 4px rgba(0,0,0,.35));}
.auth-header__title{font-family:'Archivo Black',sans-serif;font-size:16px;color:#FFF;}
.auth-screen{display:flex;flex-direction:column;gap:14px;padding:32px 20px 24px;}
.auth-screen__icon{display:flex;justify-content:center;margin-bottom:4px;}
.auth-screen__title{font-family:'Archivo Black',sans-serif;font-size:22px;text-align:center;line-height:1.3;}
.auth-screen__sub{font-size:13px;color:#9A9A9A;text-align:center;}
.auth-screen__spacer{height:6px;}
.btn-back{display:inline-flex;align-items:center;gap:4px;background:none;border:none;color:#5FCF9E;font-family:'Archivo',sans-serif;font-size:13px;font-weight:600;cursor:pointer;padding:0;}
.code-verified-badge{display:flex;align-items:center;gap:7px;background:#16332A;border:1.5px solid #1F6B4A;color:#5FCF9E;font-size:12px;font-weight:600;padding:10px 12px;border-radius:10px;}
.field{display:flex;flex-direction:column;gap:5px;}
.form-label{font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#9A9A9A;}
.input{width:100%;background:#121212;border:1.5px solid #3A3A3A;border-radius:9px;padding:10px 12px;font-family:'Archivo',sans-serif;font-size:16px;color:#FFF;outline:none;}
.input:focus{border-color:#5FCF9E;}
.input--code{font-family:'JetBrains Mono',monospace;font-size:20px;letter-spacing:0.2em;text-align:center;text-transform:uppercase;}
.input-wrap{position:relative;}
.input-wrap .input{padding-right:40px;}
.input-eye{position:absolute;right:10px;top:50%;transform:translateY(-50%);background:none;border:none;color:#6A6A6A;cursor:pointer;display:flex;align-items:center;}
.btn-primary{width:100%;background:#5FCF9E;color:#0B1F16;font-family:'Archivo',sans-serif;font-size:14px;font-weight:700;padding:13px;border-radius:10px;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;}
.btn-primary:disabled{opacity:.35;cursor:not-allowed;}
.btn-secondary{width:100%;background:transparent;color:#E0E0E0;font-family:'Archivo',sans-serif;font-size:13px;font-weight:600;padding:11px;border-radius:10px;border:1.5px solid #3A3A3A;cursor:pointer;}
.auth-method-card{display:flex;flex-direction:column;gap:11px;padding:15px;border:1.5px solid #303030;border-radius:12px;background:#151515;}
.auth-method-card__title{text-align:center;font-size:14px;font-weight:700;color:#F5F5F5;}
.auth-method-card__copy{text-align:center;margin-top:-5px;font-size:11.5px;line-height:1.4;color:#969696;}
.auth-method-divider{display:flex;align-items:center;gap:10px;color:#686868;font-size:11px;font-weight:700;padding:0 2px;}
.auth-method-divider>div{height:1px;flex:1;background:#303030;}
.auth-google-card{background:#141414;}
.auth-email-card{background:#151515;}

.btn-ghost{background:none;border:none;font-family:'Archivo',sans-serif;font-size:12px;font-weight:600;color:#5FCF9E;cursor:pointer;padding:4px 0;}
.auth-register-prompt{margin-top:4px;}
.auth-register-hint{font-size:10.5px;color:#9A9A9A;line-height:1.5;margin-top:-5px;}
.error-msg{display:flex;align-items:center;gap:5px;font-size:11.5px;color:#F87171;font-weight:600;}

.impersonation-overlay{position:fixed;inset:0;z-index:3000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,0,.76);}
.impersonation-dialog{width:100%;max-width:420px;padding:18px;background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:14px;box-shadow:0 18px 60px rgba(0,0,0,.55);color:#FFF;font-family:'Archivo',sans-serif;}
.impersonation-dialog__title{font-family:'Archivo Black',sans-serif;font-size:16px;line-height:1.25;margin-bottom:10px;color:#FFF;}
.impersonation-dialog__message{font-size:12.5px;line-height:1.55;color:#B8B8B8;white-space:pre-wrap;}
.impersonation-dialog__actions{display:flex;justify-content:flex-end;align-items:center;gap:8px;margin-top:18px;}
.impersonation-banner{position:fixed;z-index:2000;top:calc(66px + env(safe-area-inset-top, 0px));left:10px;right:10px;max-width:460px;margin:0 auto;padding:8px 10px;border:1px solid #2E2E2E;border-left:3px solid #5FCF9E;border-radius:10px;background:#141414;box-shadow:0 5px 20px rgba(0,0,0,.35);display:flex;align-items:center;gap:9px;color:#FFF;font-family:'Archivo',sans-serif;}
.impersonation-banner--readonly{border-left-color:#6FA8DC;}
.impersonation-banner--update{border-left-color:#F2C14E;}
.impersonation-banner__copy{flex:1;min-width:0;font-size:11px;line-height:1.4;font-weight:700;color:#E0E0E0;}
.impersonation-banner__exit{flex:0 0 auto;min-width:54px;justify-content:center;}
@media(max-width:380px){.impersonation-banner{left:7px;right:7px;padding:7px 8px;gap:6px}.impersonation-banner__copy{font-size:10px}}
`;
