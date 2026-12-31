import { ThemeToggle } from "./theme-toggle";
import { formText } from "@/lib/json";
import { Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { lazy, Suspense, useState, type FormEvent } from "react";
import { Ban, Eye, EyeOff, LifeBuoy, Lock, LogIn, Plug, ShieldCheck, User, Wrench } from "lucide-react";
import { CodeRain } from "@/components/fx";
import { BrandMark } from "@/components/shell";
import { unlockAdmin } from "@/lib/admin-auth.functions";
import { loginGreeting } from "@/lib/login-greeting";

// Loaded only when someone opens it, so the sign-in page stays light.
const GuestComplaint = lazy(() => import("./guest-complaint"));

// mode "maintenance" is the admin-only sign-in at /maintenance; "closed" shows the maintenance notice instead of the form.
export type LoginMode = "normal" | "maintenance" | "closed";

export function LoginPage({ mode, message, connected = true }: { mode: LoginMode; message: string; connected?: boolean }) {
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  // Set once the server asks for an authenticator code; holds what the first step entered.
  const [twoFactor, setTwoFactor] = useState<{ username: string; password: string } | null>(null);
  const [code, setCode] = useState("");
  const [complain, setComplain] = useState(false);
  // Set when the server says this account is banned (only after the right password); holds the reason the admin wrote.
  const [banned, setBanned] = useState<{ reason: string } | null>(null);
  const navigate = useNavigate();
  const unlock = useServerFn(unlockAdmin);

  async function handleSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const finishGreeting = loginGreeting.beginAttempt();
    setPending(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const username = formText(form, "username").trim();
    const password = formText(form, "password");
    if (!username || !password) {
      setError("Enter your username and password");
      setPending(false);
      finishGreeting();
      return;
    }
    try {
      const result = await unlock({ data: { username, password, ...(mode === "maintenance" ? { maintenance: true } : {}) } });
      if (result.ok) {
        await navigate({ to: "/dashboard" });
      } else if (result.banned) {
        setBanned({ reason: result.reason ?? "" });
      } else if (result.maintenance) {
        window.location.reload();
      } else if (result.twoFactor) {
        setTwoFactor({ username, password });
      } else {
        setError(result.error ?? "Incorrect username or password.");
      }
    } catch {
      setError("Unable to sign in right now. Please try again.");
    } finally {
      setPending(false);
      finishGreeting();
    }
  }

  async function handleVerify() {
    if (!twoFactor) return;
    const finishGreeting = loginGreeting.beginAttempt();
    setPending(true);
    setError("");
    try {
      if (!code.trim()) {
        setError("Enter the code from your authenticator app");
        return;
      }
      const result = await unlock({ data: { ...twoFactor, code: code.trim(), ...(mode === "maintenance" ? { maintenance: true } : {}) } });
      if (result.ok) {
        await navigate({ to: "/dashboard" });
      } else if (result.banned) {
        setTwoFactor(null);
        setCode("");
        setBanned({ reason: result.reason ?? "" });
      } else if (result.twoFactor) {
        setError(result.error ?? "Incorrect code. Try again.");
      } else {
        setTwoFactor(null);
        setCode("");
        setError(result.error ?? "Incorrect username or password.");
      }
    } catch {
      setError("Unable to sign in right now. Please try again.");
    } finally {
      setPending(false);
      finishGreeting();
    }
  }

  const step = banned || mode === "closed" ? "none" : twoFactor ? "code" : "password";
  return (
    <main className="login">
      <CodeRain />
      <ThemeToggle variant="icon" />
      <div className="login-card">
        <div className="login-hud" aria-hidden="true"><span>Secure access</span><span>Console</span></div>
        <BrandMark />
        <h1>Admin Shops</h1>
        <p>{mode === "maintenance" ? "Maintenance is on. Only the admin can sign in here." : step === "code" ? "Enter the 6-digit code from your authenticator app." : step === "password" ? "Sign in to your dashboard." : ""}</p>
        {connected ? null : (
          <div className="login-note login-sample" role="status" data-testid="not-connected">
            <h2><Plug aria-hidden="true" /> Not connected yet</h2>
            <p>Sign-in starts working once your shop server is connected. Until then you can look around with made-up data.</p>
            <div>
              <Link className="btn sm" to="/dashboard" search={{ sample: "admin" }}>Admin sample</Link>
              <Link className="btn sm ghost" to="/dashboard" search={{ sample: "seller" }}>Seller sample</Link>
            </div>
          </div>
        )}
        {mode === "closed" ? (
          <div className="login-note" role="status" data-testid="maintenance-notice">
            <h2><Wrench aria-hidden="true" /> Under maintenance</h2>
            <p>{message || "The shop is under maintenance. Please check back soon."}</p>
          </div>
        ) : null}
        {banned ? (
          <div role="alert" data-testid="ban-notice">
            <div className="login-note stop">
              <h2><Ban aria-hidden="true" /> Account banned</h2>
              <p>This account has been banned, so you can’t sign in or use it.</p>
              {banned.reason ? <p>Reason: <span data-testid="ban-reason">{banned.reason}</span></p> : null}
            </div>
            <button className="btn" type="button" onClick={() => { setBanned(null); setError(""); }}>Back to sign in</button>
          </div>
        ) : null}
        <form hidden={step !== "password"} onSubmit={(event) => void handleSignIn(event)}>
          <label htmlFor="l-user" className="lbl">Username</label>
          <div className="inp"><User aria-hidden="true" /><input id="l-user" name="username" autoComplete="username" autoCapitalize="off" spellCheck={false} /></div>
          <label htmlFor="l-pass" className="lbl">Password</label>
          <div className="inp">
            <Lock aria-hidden="true" />
            <input id="l-pass" name="password" type={showPassword ? "text" : "password"} autoComplete="current-password" />
            <button type="button" className="eye" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}</button>
          </div>
          <button className="btn" id="l-btn" type="submit" disabled={pending} style={{ marginTop: 20 }}>{pending ? <><span className="btn-spin" aria-hidden="true" /> Signing in…</> : <><LogIn aria-hidden="true" /> Sign in</>}</button>
        </form>
        {step === "code" ? (
          <form onSubmit={(event) => { event.preventDefault(); void handleVerify(); }}>
            <label htmlFor="l-code" className="lbl">Authenticator code</label>
            <div className="inp"><ShieldCheck aria-hidden="true" /><input id="l-code" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code} onChange={(event) => setCode(event.target.value)} /></div>
            <button className="btn" id="l-btn2" type="submit" disabled={pending} style={{ marginTop: 20 }}>{pending ? <><span className="btn-spin" aria-hidden="true" /> Checking…</> : <><ShieldCheck aria-hidden="true" /> Verify</>}</button>
            <button type="button" className="lnk login-link" onClick={() => { setTwoFactor(null); setCode(""); setError(""); }}>Use another account</button>
          </form>
        ) : null}
        <div className="login-err" id="l-err" role="alert">{error}</div>
        {mode === "maintenance" ? null : <button type="button" className="lnk login-link" onClick={() => setComplain(true)}><LifeBuoy aria-hidden="true" /> Any problem? Admin se complain karein</button>}
      </div>
      {complain ? <Suspense fallback={null}><GuestComplaint onClose={() => setComplain(false)} /></Suspense> : null}
    </main>
  );
}
