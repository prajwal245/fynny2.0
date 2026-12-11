import { signupAttribution } from "@/lib/attribution";
import { getLeadAttribution } from "@/lib/leadAttribution";
import { startGmailConnect } from "@/lib/caGmail.functions";
import PasswordInput from "../components/PasswordInput";
import { PASSWORD_HINT, PASSWORD_MIN } from "@/lib/passwordPolicy";
import { GoogleSignIn } from "../components/GoogleSignIn";
import { track } from "@/lib/analytics";
import { HelpedByField } from "../components/HelpedByField";
/**
 * FynHelp — first run journey, value first and short:
 * account (no confirmation email) → firm → first client → first document
 * (watch Extract work) → you're set. Agents start with sensible defaults
 * (auto recon, chase from the 5th), changeable in Settings. Connecting Gmail
 * leaves for Google, so it is offered at the end.
 */
import { cloneElement, isValidElement, useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, Building2, Check, Mail, UploadCloud, UserPlus, Users } from "lucide-react";
import { V, V2_STYLES, useV2Theme } from "../ui";
import { ProcessingCard } from "../agents";
import { supabase } from "@/integrations/supabase/client";
import { redeemPracticeTrialCode, referralApply, updatePracticePipelineSettings } from "@/lib/practice/practice.functions";
import { LAUNCH_CODE, LAUNCH_DAYS, captureLaunchCode, clearLaunchCode } from "@/lib/launchCode";
import { clearReferralCode, getReferralCode } from "@/lib/referral";
import { ICAI_HINT, cleanIcai } from "@/lib/practice/icai";
import { confirmPendingAccount, createAccount, sendSignupCode, verifySignupCode } from "@/lib/accountSignup.functions";
import { MOBILE_HINT, parseMobile } from "@/lib/practice/mobile";
import { ENTITY_TYPES, useV2 } from "../store";
import { OnboardingPanel } from "../components/OnboardingPanel";
import { FirstClientStep, KindPicker, type PracticeKind } from "../components/FirstClientStep";
import { GmailIcon } from "../components/BrandIcons";
import { gstinProblem } from "@/lib/practice/india";

export const STEPS = ["Account", "Firm", "First client", "First document", "You're set"];
const STEP_HINT = [
  "Sign in or create your login",
  "How clients see you",
  "Who the agents work for",
  "Watch Extract read it",
  "Your practice is ready",
];
/** What the agents may do on their own until the partner changes it in Settings. */
const DEFAULT_AUTONOMY = { auto_recon: true, auto_chase_day: 5 };

export default function OnboardingPage() {
  useV2Theme();
  const { session, saveFirm, addClient, addDoc, completeOnboarding, firm, firmIdReady, docs, runs } = useV2();
  const savePipeline = useServerFn(updatePracticePipelineSettings);
  const applyReferralFn = useServerFn(referralApply);
  const redeemTrialFn = useServerFn(redeemPracticeTrialCode);
  // Arrived from the launch page (or a link with ?code=): the 30-day offer is applied for them.
  const [launch] = useState(() => (typeof window === "undefined" ? null : captureLaunchCode()));
  const createAccountFn = useServerFn(createAccount);
  const sendCodeFn = useServerFn(sendSignupCode);
  const verifyCodeFn = useServerFn(verifySignupCode);
  // WhatsApp verification of the mobile number: the code step opens once a code was sent.
  const [otp, setOtp] = useState<{ sent: boolean; code: string; proof: string; for: string }>({ sent: false, code: "", proof: "", for: "" });
  const confirmPendingFn = useServerFn(confirmPendingAccount);
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState(session ? 1 : 0);
  // Account step modes: create an account, sign in, reset a password.
  const [mode, setMode] = useState<"signup" | "signin" | "forgot">(() => {
    if (typeof window === "undefined") return "signup";
    const m = new URLSearchParams(window.location.search).get("mode");
    if (m === "signin" || m === "forgot" || m === "signup") return m;
    try {
      if (sessionStorage.getItem("fynhelp.v2.expired")) return "signin";
    } catch {
      /* private mode */
    }
    // Someone who has signed in on this device before most likely wants to sign in again.
    try {
      if (localStorage.getItem("fynhelp.v2.known")) return "signin";
    } catch {
      /* private mode */
    }
    return "signup";
  });
  // Shown once when an expired session sent the user here.
  const [expired] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return !!sessionStorage.getItem("fynhelp.v2.expired");
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      sessionStorage.removeItem("fynhelp.v2.expired");
    } catch {
      /* private mode */
    }
  }, []);
  // Set while this person is creating their firm here, so we do not treat the
  // new firm as "already onboarded" and leave before the client steps.
  const settingUp = useRef(false);
  // A session that appears after mount (another tab signed in): move on.
  useEffect(() => {
    if (!session || step !== 0) return;
    setStep(1);
  }, [session, step]);
  // A returning partner or an invited teammate already has a practice: go straight in.
  useEffect(() => {
    // Only while the browser is really on onboarding: during the hand-off to the
    // client workspace this page can re-mount for a moment with fresh state.
    if (typeof window !== "undefined" && window.location.pathname !== "/app/onboarding") return;
    if (session && firm && !settingUp.current && step <= 1) navigate({ to: "/app" });
  }, [session, firm, step, navigate]);
  // An email typed on the website (hero box, demo form) carries over, so nobody types it twice.
  const [account, setAccount] = useState(() => {
    let fromLink = "";
    try {
      if (typeof window !== "undefined") fromLink = new URLSearchParams(window.location.search).get("email")?.trim().slice(0, 254) ?? "";
    } catch {
      /* ignore */
    }
    let fromName = "";
    try {
      if (typeof window !== "undefined") fromName = new URLSearchParams(window.location.search).get("name")?.trim().slice(0, 120) ?? "";
    } catch { /* no address to read */ }
    return { name: session?.name ?? fromName, isCa: false, icai: "", email: session?.email ?? fromLink, password: "", phone: session?.phone ?? "", whatsappOk: session?.whatsappOk ?? true };
  });
  const [firmForm, setFirmForm] = useState({ name: firm?.name ?? (typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("firm")?.trim().slice(0, 120) ?? ""), city: firm?.city ?? "", frn: firm?.frn ?? "", phone: firm?.phone ?? session?.phone ?? "", ref: getReferralCode() ?? "" });
  const [gstinErr, setGstinErr] = useState<string | null>(null);
  const [client, setClient] = useState({ name: "", entityType: "", gstin: "", contactName: "", email: "", phone: "" });
  const [clientId, setClientId] = useState<string | null>(null);
  const [kind, setKind] = useState<PracticeKind>("ca");
  // Sign-up is three short pages (you, your details, password); the account is created once, on the last.
  const [signupPage, setSignupPage] = useState(0);
  const [uploaded, setUploaded] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const next = () => setStep((s) => Math.min(s + 1, STEPS.length - 1));

  /** Plain-language auth errors instead of provider codes. */
  const authError = (message: string) => {
    if (/invalid login credentials/i.test(message)) return "That email and password do not match. Try again, or reset your password.";
    if (/rate limit|too many/i.test(message)) return "Too many attempts. Wait a minute and try again.";
    if (/password.*(short|characters|weak)/i.test(message)) return `Use a password of at least ${PASSWORD_MIN} characters.`;
    return message;
  };

  const signIn = async (email: string, password: string, quiet = false) => {
    let { error } = await supabase.auth.signInWithPassword({ email, password });
    // Accounts made before sign-up became instant may still wait for a link: confirm and retry once.
    if (error && /email not confirmed/i.test(error.message)) {
      await confirmPendingFn({ data: { email } }).catch(() => undefined);
      ({ error } = await supabase.auth.signInWithPassword({ email, password }));
    }
    if (error) {
      if (!quiet) toast.error(authError(error.message));
      return false;
    }
    // A returning partner (or an invited teammate) already has a practice:
    // load it, and the shell takes them straight to the portfolio.
    await completeOnboarding();
    return true;
  };

  const advanceSignup = () => {
    if (signupPage === 0) {
      if (!account.name.trim()) { toast.error("Tell us your name."); return; }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(account.email.trim())) { toast.error("Enter your work email, like you@firm.com."); return; }
      if (account.password.length < PASSWORD_MIN) { toast.error(`Use a password of at least ${PASSWORD_MIN} characters.`); return; }
      setSignupPage(1);
    }
  };

  const submitAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    // Enter on an early page moves on to the next page; only the last page creates the account.
    if (mode === "signup" && signupPage < 1) { advanceSignup(); return; }
    setBusy(true);
    const email = account.email.trim();
    try {
      if (mode === "signin") {
        // The session effect may already have moved on: go to the firm step, never past it.
        if (await signIn(email, account.password)) setStep((s) => Math.max(s, 1));
        return;
      }
      if (mode === "forgot") {
        const { error } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/app/reset-password`,
        });
        if (error) { toast.error(authError(error.message)); return; }
        toast.success("If an account exists for this email, a reset link is on its way.");
        setMode("signin");
        return;
      }
      const mobile = parseMobile(account.phone);
      if (!mobile) { toast.error("Enter a valid mobile number, for example 98200 11223."); return; }
      if (kind === "ca" && !cleanIcai(account.icai)) { toast.error("Enter your ICAI membership number: 5 or 6 digits, as on your membership card."); return; }
      // Verify the number on WhatsApp first (when switched on), so every account has a real, reachable number.
      let proof = otp.for === mobile.digits ? otp.proof : "";
      if (!proof) {
        if (!otp.sent || otp.for !== mobile.digits) {
          const sent = await sendCodeFn({ data: { phone: account.phone } }).catch(() => ({ ok: false as const, message: "We couldn't send the code. Check your connection and try again." }));
          if (!sent.ok) { toast.error(sent.message); return; }
          if (sent.required) {
            setOtp({ sent: true, code: "", proof: "", for: mobile.digits });
            toast.success(`We sent a 6-digit code on WhatsApp to ${sent.display ?? "your number"}.`);
            return;
          }
        } else {
          const checked = await verifyCodeFn({ data: { phone: account.phone, code: otp.code } }).catch(() => ({ ok: false as const, message: "We couldn't check the code. Try again." }));
          if (!checked.ok) { toast.error(checked.message); return; }
          proof = checked.proof;
          setOtp((o) => ({ ...o, proof }));
        }
      }
      const created = await createAccountFn({ data: { name: account.name.trim(), isCa: kind === "ca", practiceKind: kind, icai: kind === "ca" ? account.icai.trim() : "", phoneProof: proof || undefined, email, password: account.password, phone: account.phone, whatsappOk: account.whatsappOk, attribution: signupAttribution(), lead: getLeadAttribution() } }).catch(
        () => ({ ok: false as const, message: "We couldn't create your account just now. Check your connection and try again." }),
      );
      if (!created.ok) { toast.error(created.message); return; }
      if (!(await signIn(email, account.password, created.existed))) {
        if (created.existed) {
          toast.info("An account already exists for this email. Sign in, or reset your password.");
          setMode("signin");
        }
        return;
      }
      if (!created.existed) {
        track("sign_up", { method: "email" });
        setFirmForm((f) => ({ ...f, phone: f.phone || mobile.digits}));
      }
      setStep((s) => Math.max(s, 1));
    } finally {
      setBusy(false);
    }
  };

  const submitFirm = async (e: React.FormEvent) => {
    e.preventDefault();
    settingUp.current = true;
    setBusy(true);
    const { ref: referralCode, ...firmDetails } = firmForm;
    // The mobile was given at sign-up; ask again only if it was not.
    const phone = parseMobile(account.phone) ? account.phone : firmForm.phone;
    if (!parseMobile(phone)) {
      toast.error("Enter a valid mobile number, for example 98200 11223.");
      settingUp.current = false;
      setBusy(false);
      return;
    }
    const ok = await saveFirm({
      ...firmDetails,
      phone,
      whatsappOk: account.whatsappOk || session?.whatsappOk,
      partnerName: account.name || session?.name || "",
      email: account.email || session?.email || "",
    });
    setBusy(false);
    if (!ok) {
      settingUp.current = false;
      return;
    }
    // Agents start with the usual defaults; the partner can change them in Settings.
    void savePipeline({ data: DEFAULT_AUTONOMY }).catch(() => undefined);
    if (launch) {
      const done = await redeemTrialFn({ data: { code: LAUNCH_CODE } }).then(() => true, () => false);
      if (done) {
        toast.success(`Launch offer applied: ${LAUNCH_DAYS} days free, counted from your first upload.`);
        clearLaunchCode();
      } else toast.info("We could not apply the launch code just now. Write to support@fynhelp.com and we will add it.");
    }
    // A referral code (from a link, or typed here) is attached now; the reward comes with the first client.
    if (referralCode.trim()) {
      const res = await applyReferralFn({ data: { code: referralCode } }).catch(() => ({ ok: false as const, message: "We could not check the referral code just now. You can add it later by writing to support@fynhelp.com." }));
      if (res.ok) toast.success(`Referral applied. You and ${res.referrerName} each get a free month when you add your first client.`);
      else toast.info(res.message);
      clearReferralCode();
    }
    next();
  };

  /** Real Google consent. After connecting, Google sends the user back to Documents to upload or wait for mail. */
  const connectGmail = async () => {
    try {
      const fid = await firmIdReady();
      if (!fid) throw new Error("Create your practice first");
      // After Google's consent the partner lands in Settings, where the first check runs and shows what it found.
      try { window.sessionStorage.setItem("fynhelp.gmail.return", "/app/settings"); } catch { /* private mode */ }
      const { url } = await startGmailConnect({ data: { firmId: fid, origin: window.location.origin } });
      window.location.href = url;
    } catch (e) {
      // The technical reason goes to the console; the person gets a next step.
      console.warn("[onboarding] Gmail connect failed", e);
      toast.info("Gmail isn't available just yet. Carry on, and connect it later from Settings.");
    }
  };

  const submitClient = (e: React.FormEvent) => {
    e.preventDefault();
    const gp = client.gstin.trim() ? gstinProblem(client.gstin) : null;
    setGstinErr(gp);
    if (gp) return;
    if (!client.entityType) { toast.info("Choose the entity type. The year-end checks depend on it."); return; }
    const created = addClient({ ...client, gstin: client.gstin.trim().toUpperCase() });
    setClientId(created.id);
    track("onboarding_step_completed", { step: "client", result: "added", kind });
    setStep(4);
  };

  // Skipping is a normal path. Either way the next screen is the finish.
  const skipClient = () => {
    track("onboarding_step_completed", { step: "client", result: "skipped", kind });
    setStep(4);
  };

  const upload = (files: FileList | null) => {
    if (!files || files.length === 0 || !clientId) return;
    const file = files[0];
    addDoc(file.name, clientId, "Manual", file);
    setUploaded(file.name);
  };

  // The first document, as the Extract agent reports it (real state, not a timer).
  const firstDoc = uploaded ? docs.find((d) => d.clientId === clientId && d.name === uploaded) : undefined;
  const firstRun = runs.find((r) => r.agent === "extract" && r.clientId === clientId);
  const reading = Boolean(uploaded) && (!firstDoc || ["Uploading", "Queued", "Processing"].includes(firstDoc.status) || firstRun?.status === "running");

  const finish = async () => {
    // Wait for the workspace to load, so the shell does not bounce the user
    // back to onboarding (or the portfolio) while it reloads.
    await completeOnboarding();
    track("onboarding_completed", { role: "practice", with_client: Boolean(clientId), with_document: Boolean(uploaded) });
    // Land inside the client, where the next best action is already waiting.
    if (clientId) navigate({ to: "/app/clients/$clientId", params: { clientId } });
    else navigate({ to: "/app" });
  };

  const clientName = client.name.trim() || "your client";
  // One bar for the whole set-up: two short sign-up pages, then firm and client. Uploading a first document happens in the client workspace.
  const PROGRESS = ["Your details", "About you", "Your firm"];
  // The client screen is an optional extra after the three steps, so the bar is already full there.
  const progress = step === 0 ? (mode === "signup" ? signupPage : -1) : step === 1 ? 2 : PROGRESS.length;

  return (
    <div className="onb" data-step={step}>
      <style>{V2_STYLES + ONB_STYLES}</style>
      <div className="onb-main">
        <a className="onb-brand" href="/" aria-label="FynHelp home" style={{ color: "inherit", textDecoration: "none" }}>
          <span className="onb-logo">F</span>
          <span style={{ fontWeight: 700, letterSpacing: "-0.02em" }}>FynHelp</span>
          <span style={{ color: V.muted, fontSize: 12.5 }}>Practice OS for CA and accounting firms</span>
        </a>

        {progress >= 0 && (
          <div className="onb-seg" role="progressbar" aria-label="Setup progress" aria-valuemin={1} aria-valuemax={PROGRESS.length} aria-valuenow={Math.min(progress + 1, PROGRESS.length)} aria-valuetext={`Step ${Math.min(progress + 1, PROGRESS.length)} of ${PROGRESS.length}: ${PROGRESS[Math.min(progress, PROGRESS.length - 1)]}`}>
            {PROGRESS.map((label, i) => (
              <span key={label} data-on={i <= progress} data-current={i === progress} />
            ))}
          </div>
        )}

        <AnimatePresence mode="wait">
          <motion.div
            key={`${step}:${mode}`}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.26, ease: "easeOut" }}
            className="onb-card"
          >
            {progress >= 0 && progress < PROGRESS.length && (
              <div className="onb-eyebrow">
                Step {progress + 1} of {PROGRESS.length} · {PROGRESS[progress]}
              </div>
            )}
            {step === 2 && <div className="onb-eyebrow">All set · One optional extra</div>}

            {step === 0 && (
              <form onSubmit={submitAccount} style={{ display: "grid", gap: 16 }} data-auth-mode={mode}>
                <div>
                  <h1 className="onb-title">
                    {mode === "signin" ? "Welcome back" : mode === "forgot" ? "Reset your password" : signupPage === 0 ? "Let's set up your practice" : "A little about you"}
                  </h1>
                  <p className="onb-sub">
                    {mode === "signin"
                      ? "Sign in to your practice. Everything is where your team left it."
                      : mode === "forgot"
                        ? "Enter your work email and we will send a link to set a new password."
                        : signupPage === 0
                          ? "Four agents do the month-end work. You review and sign off. About a minute, no card needed."
                          : kind === "ca" ? "We check every CA's ICAI membership number. Your mobile is used only for alerts you ask for." : "Tell us how you work so FynHelp speaks your language. Your mobile is used only for alerts you ask for."}
                  </p>
                </div>
                {expired && mode === "signin" && (
                  <div role="status" data-testid="session-expired" style={{ fontSize: 13, padding: "10px 12px", borderRadius: 10, background: V.warnBg, color: V.warnFg }}>
                    Your session ended. Sign in again to pick up where you left off.
                  </div>
                )}
                {mode !== "forgot" && (mode !== "signup" || signupPage === 0) && <div><GoogleSignIn label={mode === "signup" ? "Sign up with Google" : "Continue with Google"} /></div>}
                {mode === "signup" && signupPage === 0 && launch && (
                  <div role="status" data-testid="launch-chip" style={{ fontSize: 13, padding: "10px 12px", borderRadius: 12, background: V.blue, color: V.ink, display: "flex", gap: 8, alignItems: "center" }}>
                    <b>Launch offer applied.</b> {LAUNCH_DAYS} days free, no card needed.
                  </div>
                )}
                {mode === "signup" && signupPage === 0 && (
                  <Field label="Full name"><input className="v2-input" required autoFocus autoComplete="name" value={account.name} onChange={(e) => setAccount({ ...account, name: e.target.value })} placeholder="Priya Rao" /></Field>
                )}
                {mode === "signup" && signupPage === 1 && (
                  <>
                    <KindPicker kind={kind} setKind={(k) => { setKind(k); setAccount({ ...account, isCa: k === "ca", icai: k === "ca" ? account.icai : "" }); }} legend="I work in a" />
                    {kind === "ca" && (
                      <Field label="ICAI membership number" hint={ICAI_HINT}><input className="v2-input" required inputMode="numeric" maxLength={8} value={account.icai} onChange={(e) => setAccount({ ...account, icai: e.target.value })} placeholder="245981" data-testid="icai-number" /></Field>
                    )}
                    <Field label="Mobile number" hint={MOBILE_HINT}>
                      <input className="v2-input" type="tel" inputMode="tel" required autoComplete="tel" value={account.phone} onChange={(e) => setAccount({ ...account, phone: e.target.value })} placeholder="98200 11223" aria-describedby="mobile-why" />
                    </Field>
                    <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12.5, color: V.body, lineHeight: 1.5, marginTop: -6 }}>
                      <input type="checkbox" checked={account.whatsappOk} onChange={(e) => setAccount({ ...account, whatsappOk: e.target.checked })} style={{ marginTop: 3 }} />
                      <span id="mobile-why">Receive updates and alerts on WhatsApp</span>
                    </label>
                    <HelpedByField />
                  </>
                )}
                {(mode !== "signup" || signupPage === 0) && <Field label="Work email"><input className="v2-input" type="email" required autoFocus={mode !== "signup"} autoComplete="email" value={account.email} onChange={(e) => setAccount({ ...account, email: e.target.value })} placeholder="you@firm.com" /></Field>}
                {mode !== "forgot" && (mode !== "signup" || signupPage === 0) && (
                  <Field
                    label="Password"
                    aside={mode === "signin" ? <button type="button" className="v2-link" style={{ fontSize: 12 }} onClick={() => setMode("forgot")}>Forgot password?</button> : undefined}
                  >
                    <PasswordInput className="v2-input" required minLength={mode === "signin" ? 1 : PASSWORD_MIN} autoComplete={mode === "signin" ? "current-password" : "new-password"} value={account.password} onChange={(e) => setAccount({ ...account, password: e.target.value })} placeholder={mode === "signin" ? "Your password" : PASSWORD_HINT} />
                  </Field>
                )}
                {mode === "signup" && otp.sent && (
                  <Field label="Code from WhatsApp" hint="6 digits, valid for 10 minutes.">
                    <input className="v2-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus value={otp.code} onChange={(e) => setOtp({ ...otp, code: e.target.value.replace(/\D/g, "") })} placeholder="123456" data-testid="otp-code" />
                    <span style={{ fontSize: 12.5 }}>
                      Wrong number or no message?{" "}
                      <button type="button" className="v2-link" onClick={() => { setOtp({ sent: false, code: "", proof: "", for: "" }); setSignupPage(1); }}>Change number or resend</button>
                    </span>
                  </Field>
                )}
                <div style={{ display: "flex", gap: 10 }}>
                  {mode === "signup" && signupPage > 0 && (
                    <button className="v2-btn v2-btn-ghost v2-btn-lg" type="button" onClick={() => setSignupPage((p) => Math.max(0, p - 1))} disabled={busy}>Back</button>
                  )}
                  <button className="v2-btn v2-btn-primary v2-btn-lg v2-btn-block" style={{ flex: 1 }} type="submit" data-busy={busy} disabled={busy || (mode === "signup" && signupPage === 1 && otp.sent && otp.code.length !== 6)} data-testid="account-continue">
                    {mode === "signin" ? "Sign in" : mode === "forgot" ? "Send reset link" : signupPage < 1 ? "Continue" : otp.sent ? "Verify and create account" : "Create account"}
                  </button>
                </div>
                <p className="onb-foot" style={{ textAlign: "center" }}>
                  {mode === "signup" ? (
                    signupPage > 0 ? null : <>Already have an account, or invited by your firm? <button type="button" className="v2-link" onClick={() => setMode("signin")}>Sign in</button></>
                  ) : mode === "forgot" ? (
                    <>Remembered it? <button type="button" className="v2-link" onClick={() => setMode("signin")}>Back to sign in</button></>
                  ) : (
                    <>New to FynHelp? <button type="button" className="v2-link" onClick={() => setMode("signup")}>Create an account</button></>
                  )}
                </p>
                {mode === "signup" && signupPage === 1 && (
                  <p className="onb-foot" style={{ textAlign: "center", marginTop: -6 }}>
                    Free trial: 14 days from your first upload. No card needed. By creating an account you agree to the{" "}
                    <a className="v2-link" href="/terms" target="_blank" rel="noreferrer">Terms</a> and{" "}
                    <a className="v2-link" href="/privacy" target="_blank" rel="noreferrer">Privacy policy</a>.
                  </p>
                )}
              </form>
            )}

            {step === 1 && (
              <form onSubmit={submitFirm} style={{ display: "grid", gap: 16 }}>
                <Intro icon={<Building2 size={20} />} title={kind === "inhouse" ? "Name your company" : "Name your firm"} text={kind === "inhouse" ? "This name goes on every report FynHelp prepares for your team." : "Your firm's name goes on every MIS and every message the Chaser sends. Everything else can wait."} />
                <Field label={kind === "inhouse" ? "Company name" : "Firm name"}><input className="v2-input" required autoFocus value={firmForm.name} onChange={(e) => setFirmForm({ ...firmForm, name: e.target.value })} placeholder={kind === "inhouse" ? "Acme India Pvt Ltd" : "Mehta and Associates"} /></Field>
                {!parseMobile(account.phone) && (
                  <Field label="Your mobile number" hint={MOBILE_HINT}>
                    <input className="v2-input" type="tel" inputMode="tel" required autoComplete="tel" value={firmForm.phone} onChange={(e) => setFirmForm({ ...firmForm, phone: e.target.value })} placeholder="98200 11223" />
                  </Field>
                )}
                <details className="onb-more">
                  <summary>More details <span>(optional: city, registration number, referral code)</span></summary>
                  <div style={{ marginTop: 14 }}>
                <div className="onb-2col">
                      <Field label="City" optional><input className="v2-input" value={firmForm.city} onChange={(e) => setFirmForm({ ...firmForm, city: e.target.value })} placeholder="Bengaluru" /></Field>
                      <Field label="Firm registration number" optional><input className="v2-input" value={firmForm.frn} onChange={(e) => setFirmForm({ ...firmForm, frn: e.target.value })} placeholder="012345S" /></Field>
                      <Field label="Referral code" optional><input className="v2-input" value={firmForm.ref} onChange={(e) => setFirmForm({ ...firmForm, ref: e.target.value.toUpperCase() })} placeholder="FHXXXXXX" autoComplete="off" /></Field>
                    </div>
                  </div>
                </details>
                <Actions>
                  <button className="v2-btn v2-btn-primary v2-btn-lg" type="submit" data-busy={busy} disabled={busy}>Continue <ArrowRight size={15} /></button>
                </Actions>
              </form>
            )}

            {step === 2 && (
              <FirstClientStep showKind={false} kind={kind} setKind={setKind} client={client} setClient={setClient} gstinErr={gstinErr} clearGstinErr={() => setGstinErr(null)} onSubmit={submitClient} onSkip={skipClient} />
            )}

            {step === 3 && (
              <div style={{ display: "grid", gap: 16 }}>
                <Intro icon={<UploadCloud size={20} />} title={`Upload a document for ${clientName}`} text="A bank statement works best. The Extract agent structures every line; anything it is unsure about waits for you in the Review Queue." />
                {uploaded ? (
                  <div style={{ display: "grid", gap: 14 }} data-testid="first-doc">
                    {firstRun ? (
                      <ProcessingCard run={firstRun} />
                    ) : (
                      <div className="onb-result">
                        <Check size={16} /> {uploaded}
                      </div>
                    )}
                    {firstDoc && !reading && firstDoc.status !== "Failed" && (
                      <div className="onb-stats">
                        <Stat n={firstDoc.txnCount ?? 0} label="transactions structured" />
                        <Stat n={firstDoc.reviewCount ?? 0} label="waiting for your review" tone={firstDoc.reviewCount ? "warn" : undefined} />
                        <Stat n={firstDoc.duplicateCount ?? 0} label="duplicates skipped" />
                      </div>
                    )}
                    {firstDoc?.status === "Failed" && (
                      <div className="onb-note" style={{ color: V.maroon }}>{firstDoc.error ?? "This file could not be read."} You can upload another file later from the client's Documents tab.</div>
                    )}
                    <Actions>
                      <button className="v2-btn v2-btn-primary" onClick={next}>
                        Continue <ArrowRight size={15} />
                      </button>
                      {reading && <span className="onb-foot">Extract keeps reading in the background.</span>}
                    </Actions>
                  </div>
                ) : (
                  <>
                    <label className="onb-drop" data-testid="first-doc-drop">
                      <span className="onb-drop-icon"><UploadCloud size={20} /></span>
                      <span style={{ fontSize: 14.5, fontWeight: 600 }}>Choose a bank statement or bill</span>
                      <span style={{ fontSize: 12.5, color: V.body }}>CSV, Excel, Tally XML, PDF or a photo</span>
                      <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,.xml,.pdf,.xlsx,.xls,.jpg,.jpeg,.png,.webp" hidden onChange={(e) => upload(e.target.files)} />
                    </label>
                    <Actions>
                      <button className="v2-btn v2-btn-quiet" onClick={next}>I'll upload later</button>
                    </Actions>
                  </>
                )}
              </div>
            )}

            {step === 4 && (
              <div style={{ display: "grid", gap: 16 }} data-testid="onboarding-done">
                <Intro icon={<Check size={20} />} title={`${firm?.name || firmForm.name || "Your practice"} is ready`} text="Here is where things stand, and the one thing to do next." />
                <ul className="onb-checklist">
                  <Checked ok label="Firm set up" detail={firmForm.city ? `${firm?.name || firmForm.name}, ${firmForm.city}` : undefined} />
                  <Checked ok={Boolean(clientId)} label={clientId ? `${clientName} added` : "First client"} detail={clientId ? undefined : "Add one from Clients whenever you are ready"} />
                  <Checked
                    ok={Boolean(firstDoc && firstDoc.status !== "Failed")}
                    label={firstDoc ? `${firstDoc.name} read` : "First document"}
                    detail={firstDoc && firstDoc.status !== "Failed" ? `${firstDoc.txnCount ?? 0} transactions${firstDoc.reviewCount ? `, ${firstDoc.reviewCount} to review` : ""}` : "Upload from the client's Documents tab"}
                  />
                  <Checked ok label="Agents on duty" detail="Recon runs as soon as a month is complete; missing statements are chased from the 5th. Change it in Settings." />
                </ul>
                <div className="onb-note">
                  <b>Next:</b>{" "}
                  {firstDoc && firstDoc.status !== "Failed"
                    ? firstDoc.reviewCount
                      ? `confirm the ${firstDoc.reviewCount} line${firstDoc.reviewCount === 1 ? "" : "s"} in review, then upload the books (Tally or ledger) so Recon can match the month.`
                      : "upload the books (Tally or ledger) so Recon can match the month."
                    : clientId
                      ? "upload a bank statement and the books for the month."
                      : "add your first client from Clients, then upload a bank statement and the books for the month."}
                </div>
                <Actions>
                  <button className="v2-btn v2-btn-primary v2-btn-lg" onClick={finish}>{clientId ? "Open the client workspace" : "Open your workspace"} <ArrowRight size={15} /></button>
                  <button className="v2-btn v2-btn-ghost" onClick={connectGmail}>
                    <GmailIcon size={16} /> Connect Gmail
                  </button>
                  <button className="v2-btn v2-btn-quiet" onClick={() => void completeOnboarding().then(() => navigate({ to: "/app/settings" }))}>
                    <Users size={15} /> Invite your team
                  </button>
                </Actions>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>

      <OnboardingPanel
        step={step}
        mode={mode}
        firmName={firmForm.name || firm?.name || ""}
        partnerName={account.name || session?.name || ""}
        client={{ name: client.name, contact: client.contactName }}
        docName={uploaded}
        reading={reading}
        txns={firstDoc?.txnCount ?? 0}
        review={firstDoc?.reviewCount ?? 0}
      />
    </div>
  );
}

function Stat({ n, label, tone }: { n: number; label: string; tone?: "warn" }) {
  return (
    <div className="onb-stat" data-tone={tone}>
      <span className="num">{n}</span>
      <span>{label}</span>
    </div>
  );
}


function Checked({ ok, label, detail }: { ok: boolean; label: string; detail?: string }) {
  return (
    <li data-ok={ok}>
      <span className="onb-dot">{ok ? <Check size={12} strokeWidth={3} /> : "·"}</span>
      <span>
        <span style={{ fontWeight: 600 }}>{label}</span>
        {detail && <span style={{ display: "block", fontSize: 12.5, color: V.body, marginTop: 2 }}>{detail}</span>}
      </span>
    </li>
  );
}

function Actions({ children }: { children: React.ReactNode }) {
  return <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginTop: 4 }}>{children}</div>;
}

function Intro({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0,1fr)", gap: 14, alignItems: "start", marginBottom: 4 }}>
      <span style={{ width: 40, height: 40, borderRadius: 13, background: V.blue, color: V.brandDeep, display: "grid", placeItems: "center" }}>{icon}</span>
      <div>
        <h2 style={{ fontSize: 18, letterSpacing: "-0.01em" }}>{title}</h2>
        <p style={{ margin: "5px 0 0", fontSize: 13.5, color: V.body, lineHeight: 1.6 }}>{text}</p>
      </div>
    </div>
  );
}

function Field({ label, children, optional, aside, hint }: { label: string; children: React.ReactNode; optional?: boolean; aside?: React.ReactNode; hint?: string }) {
  // Ties the label to its control so clicking it focuses the input and
  // screen readers announce the field name.
  const auto = useId();
  const child = isValidElement<{ id?: string }>(children) ? children : null;
  const id = child?.props.id ?? auto;
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <label className="v2-label" htmlFor={child ? id : undefined}>
          {label}
          {optional && <span style={{ textTransform: "none", letterSpacing: 0, fontWeight: 400, marginLeft: 6 }}>optional</span>}
        </label>
        {aside}
      </div>
      {child ? cloneElement(child, { id }) : children}
      {hint && <div style={{ fontSize: 11.5, color: V.muted, marginTop: 4 }}>{hint}</div>}
    </div>
  );
}

const ONB_STYLES = `
.onb { min-height:100vh; display:grid; grid-template-columns:minmax(0,1fr) minmax(0,520px); background:${V.card}; }
.onb-main { padding:28px clamp(18px,5vw,64px) 48px; display:flex; flex-direction:column; align-items:center; gap:22px; min-height:100vh; }
.onb-main > .onb-card { margin-top:clamp(16px,7vh,72px); }
.onb-main > * { width:100%; max-width:560px; }
.onb-brand { display:flex; align-items:center; gap:10px; font-size:15px; }
.onb-logo { width:28px; height:28px; border-radius:9px; background:${V.ink}; color:#fff; display:grid; place-items:center; font-weight:700; font-size:14px; }
.onb-seg { display:grid; grid-auto-flow:column; grid-auto-columns:1fr; gap:6px; margin-top:2px; }
.onb-seg span { height:4px; border-radius:999px; background:var(--v2-line); transition:background .35s ease, transform .35s ease; transform-origin:left; }
.onb-seg span[data-on="true"] { background:${V.ink}; }
.onb-seg span[data-current="true"] { background:${V.coral}; }
.onb-card { background:transparent; padding:clamp(4px,1vw,12px) 0 0; }
.onb-eyebrow { font-size:11px; letter-spacing:.14em; text-transform:uppercase; color:${V.muted}; font-weight:700; margin-bottom:16px; }
.onb-title { font-size:clamp(24px,3vw,30px); letter-spacing:-0.03em; line-height:1.15; margin:0; }
.onb-sub { margin:8px 0 4px; font-size:14px; color:${V.body}; line-height:1.6; }
.onb-foot { font-size:12.5px; color:${V.muted}; margin:0; }
.onb-more summary { cursor:pointer; font-size:13px; font-weight:600; color:${V.ink}; }
.onb-more summary span { font-weight:400; color:${V.muted}; }
.onb-2col { display:grid; gap:16px; grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr)); }
.onb-drop { display:grid; justify-items:center; gap:6px; text-align:center; border:1.5px dashed var(--v2-dash); border-radius:18px; padding:36px 20px; cursor:pointer; transition:border-color .2s ease, background .2s ease; }
.onb-drop:hover { border-color:${V.ink}; background:rgba(217,43,43,.08); }
.onb-drop-icon { width:46px; height:46px; border-radius:14px; background:${V.blue}; color:${V.brandDeep}; display:grid; place-items:center; margin-bottom:6px; }
.onb-stats { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:10px; }
.onb-stat { background:${V.gray}; border-radius:14px; padding:12px 14px; display:grid; gap:2px; font-size:12px; color:${V.body}; }
.onb-stat .num { font-size:22px; font-weight:600; color:${V.ink}; letter-spacing:-0.02em; }
.onb-stat[data-tone="warn"] .num { color:${V.warnFg}; }
.onb-note { background:${V.gray}; border-radius:14px; padding:12px 14px; font-size:13px; color:${V.body}; line-height:1.55; }
.onb-result { display:flex; gap:8px; align-items:center; font-weight:600; }
.onb-toggle, .onb-channel { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:14px; align-items:center; border:1px solid ${V.line}; border-radius:16px; padding:14px 16px; }
.onb-channel { grid-template-columns:auto minmax(0,1fr) auto; }
.onb-channel-icon { width:36px; height:36px; border-radius:11px; background:${V.gray}; display:grid; place-items:center; }
.onb-toggle-label { font-size:14px; font-weight:600; }
.onb-toggle-text { font-size:12.5px; color:${V.body}; margin-top:3px; line-height:1.5; }
.onb-pill { font-size:11.5px; color:${V.muted}; border:1px solid ${V.line}; border-radius:999px; padding:4px 10px; white-space:nowrap; }
.onb-switch { width:46px; height:26px; border-radius:999px; border:0; background:var(--v2-switch); position:relative; cursor:pointer; transition:background .35s ease; flex:0 0 auto; }
.onb-switch span { position:absolute; top:3px; left:3px; width:20px; height:20px; border-radius:999px; background:#fff; box-shadow:0 2px 4px rgba(0,0,0,.25); transition:transform .45s cubic-bezier(.34,1.56,.64,1), width .25s ease; }
.onb-switch:active span { width:25px; }
.onb-switch[data-on="true"] { background:${V.green}; }
.onb-switch[data-on="true"] span { transform:translateX(20px); }
.onb-switch[data-on="true"]:active span { transform:translateX(15px); }
.onb-switch:focus-visible { outline:2px solid ${V.ink}; outline-offset:2px; }
.onb-checklist { list-style:none; margin:0; padding:0; display:grid; gap:10px; }
.onb-checklist li { display:grid; grid-template-columns:auto minmax(0,1fr); gap:12px; align-items:start; font-size:13.5px; }
.onb-checklist .onb-dot { width:22px; height:22px; border-radius:999px; display:grid; place-items:center; background:${V.gray}; color:${V.muted}; font-size:12px; }
.onb-checklist li[data-ok="true"] .onb-dot { background:rgba(31,90,70,.14); color:${V.green}; }
@media (max-width:980px) { .onb { grid-template-columns:minmax(0,1fr); } .onb-panel { display:none !important; } }
@media (max-width:560px) { .onb-stats { grid-template-columns:minmax(0,1fr); } }
`;
