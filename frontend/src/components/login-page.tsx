import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { lazy, Suspense, useState, type FormEvent } from "react";
import capturedCSS from "../styles/site.css?raw";
import { unlockAdmin } from "@/lib/admin-auth.functions";
import { loginGreeting } from "@/lib/login-greeting";

// The bronze main button: Sign In, Verify and Back to sign in.
const BTN = "btn items-center [background:linear-gradient(90deg,rgb(106,52,16)_0%,rgb(168,91,35)_24%,rgb(220,141,62)_52%,rgb(168,91,35)_78%,rgb(106,52,16)_100%)] border border-solid border-site-import-primary rounded-[18px] flex gap-[8px] h-[58px] justify-center tracking-[0.6px] mt-[22px] uppercase w-full [text-shadow:rgba(0,0,0,0.45)_0px_1px_2px] [&:disabled]:opacity-70";

// Loaded only when someone opens it, so the sign-in page stays light.
const GuestComplaint = lazy(() => import("./guest-complaint"));

// mode "maintenance" is the admin-only sign-in at /maintenance; "closed" shows the maintenance notice instead of the form.
export type LoginMode = "normal" | "maintenance" | "closed";

export function LoginPage({ mode, message }: { mode: LoginMode; message: string }) {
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
    const username = String(form.get("username") ?? "").trim();
    const password = String(form.get("password") ?? "");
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

  return (
    <>
      <style>{capturedCSS}</style>
      <div className="items-center flex justify-center min-h-screen overflow-hidden p-[20px]" id="login">
        <svg className="absolute" width="0" height="0" aria-hidden="true">
          <defs>
            <linearGradient id="cgA" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#f0b877" />
              <stop offset=".45" stopColor="#b86d33" />
              <stop offset="1" stopColor="#6e3a17" />
            </linearGradient>
            <linearGradient id="cgB" x1="1" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#8a4a20" />
              <stop offset=".5" stopColor="#d79a5c" />
              <stop offset="1" stopColor="#7a4019" />
            </linearGradient>
            <g id="cornerArt">
              <path d="M2 2H98C80 5 58 12 42 26C28 39 26 58 30 80C33 100 27 126 8 148H2Z" fill="url(#cgA)" stroke="#f6d3a0" strokeWidth="1.2" />
              <path d="M8 8H80C64 13 48 22 38 34C28 46 27 64 30 82C32 98 27 118 10 138H8Z" fill="url(#cgB)" opacity=".95" />
              <path d="M12 14C34 16 46 26 44 44C43 58 36 66 30 82" fill="none" stroke="#3a1c09" strokeWidth="1.6" strokeLinecap="round" />
              <path d="M12 30C26 32 34 40 32 54C31 62 26 70 22 84" fill="none" stroke="#3a1c09" strokeWidth="1.4" strokeLinecap="round" />
              <path d="M12 48C20 50 24 56 22 66C21 72 18 78 14 90" fill="none" stroke="#3a1c09" strokeWidth="1.2" strokeLinecap="round" />
              <path d="M14 10H84" stroke="#fde3b5" strokeWidth="1" opacity=".75" />
              <path d="M10 14V120" stroke="#fde3b5" strokeWidth="1" opacity=".5" />
              <circle cx="48" cy="12" r="2.2" fill="#fde3b5" />
            </g>
          </defs>
        </svg>
        <div className="lcard [background:linear-gradient(135deg,rgba(80,50,26,0.16),rgba(6,3,1,0.34)_55%,rgba(0,0,0,0.42))] max-w-[372px] pt-[36px] pr-[24px] pb-[22px] pl-[24px] w-full z-2">
          <svg className="corner left-[-2px] pointer-events-none absolute top-[-2px] z-3 [clip-path:inset(0px_round_30px_0px_0px)] [filter:drop-shadow(rgba(0,0,0,0.6)_0px_2px_4px)]" viewBox="0 0 100 150" aria-hidden="true">
            <use {...({ href: "#cornerArt" } as any)} />
          </svg>
          <svg className="corner tr pointer-events-none absolute right-[-2px] top-[-2px] z-3 [clip-path:inset(0px_round_30px_0px_0px)] [filter:drop-shadow(rgba(0,0,0,0.6)_0px_2px_4px)]" viewBox="0 0 100 150" aria-hidden="true">
            <use {...({ href: "#cornerArt" } as any)} />
          </svg>
          <svg className="corner bl bottom-[-2px] left-[-2px] pointer-events-none absolute z-3 [clip-path:inset(0px_round_30px_0px_0px)] [filter:drop-shadow(rgba(0,0,0,0.6)_0px_2px_4px)]" viewBox="0 0 100 150" aria-hidden="true">
            <use {...({ href: "#cornerArt" } as any)} />
          </svg>
          <svg className="corner br bottom-[-2px] pointer-events-none absolute right-[-2px] z-3 [clip-path:inset(0px_round_30px_0px_0px)] [filter:drop-shadow(rgba(0,0,0,0.6)_0px_2px_4px)]" viewBox="0 0 100 150" aria-hidden="true">
            <use {...({ href: "#cornerArt" } as any)} />
          </svg>
          <h1 className="[background:linear-gradient(rgb(248,213,150)_0%,rgb(217,146,74)_55%,rgb(168,98,42)_100%)_padding-box_text] text-transparent tracking-[0.5px] leading-[1.1] mt-[8px] mr-0 mb-[22px] ml-0 text-center whitespace-nowrap [filter:drop-shadow(rgba(0,0,0,0.65)_0px_2px_5px)] [text-shadow:none]">Admin Shops</h1>
          {mode === "closed" ? (
            <div className="text-center" role="status" data-testid="maintenance-notice">
              <div className="text-[44px] leading-none" aria-hidden="true">🛠️</div>
              <h2 className="text-[#f0c27d] text-[22px] font-bold tracking-[0.6px] mt-[12px] uppercase">Under maintenance</h2>
              <p className="text-[#e2bc88] text-[15px] mt-[10px] whitespace-pre-line">{message || "The shop is under maintenance. Please check back soon."}</p>
            </div>
          ) : null}
          {mode === "maintenance" ? <p className="text-[#f0c27d] text-[13px] text-center tracking-[0.6px] uppercase -mt-[10px] mb-[4px]">🛠️ Maintenance · admin sign-in</p> : null}
          {banned ? (
            <div className="text-center" role="alert" data-testid="ban-notice">
              <svg className="mx-auto h-[84px] w-[84px] [filter:drop-shadow(rgba(239,68,68,0.55)_0px_0px_14px)]" viewBox="0 0 48 48" fill="none" stroke="#ef4444" strokeWidth="5" strokeLinecap="round" aria-hidden="true">
                <circle cx="24" cy="24" r="19" />
                <path d="M10.6 10.6l26.8 26.8" />
              </svg>
              <h2 className="text-[#f8d596] text-[24px] font-bold tracking-[0.4px] mt-[14px]">Account banned</h2>
              <p className="text-[#e2bc88] text-[15px] leading-[1.5] mt-[8px]">This account has been banned, so you can&rsquo;t sign in or use it.</p>
              {banned.reason ? (
                <div className="mt-[16px] rounded-[16px] border border-solid border-[#a8463a] bg-[rgba(70,14,9,0.5)] px-[16px] py-[12px] text-left">
                  <div className="text-[#ff9a8a] text-[12px] font-bold tracking-[2px] uppercase">Reason</div>
                  <div className="text-[#fcf3eb] text-[15px] mt-[4px] whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="ban-reason">{banned.reason}</div>
                </div>
              ) : null}
              <button className={BTN} type="button" onClick={() => { setBanned(null); setError(""); }}>Back to sign in</button>
            </div>
          ) : null}
          <form id="l-step1" className={twoFactor || mode === "closed" || banned ? "hidden!" : undefined} onSubmit={handleSignIn}>
            <label htmlFor="l-user" className="f text-[#e2bc88] block text-[16px] tracking-[0.4px] mt-[14px] mr-0 mb-[8px] ml-0 uppercase">Username</label>
            <div className="inp items-center flex gap-[12px] h-[56px] py-0 px-[16px]"><svg className="flex-none h-[20px] opacity-100 w-[20px]" viewBox="0 0 24 24" fill="#c98a4b"><circle cx="12" cy="8" r="4.2" /><path d="M3.5 21c0-4.6 3.8-7 8.5-7s8.5 2.4 8.5 7z" /></svg><input className="bg-none [background-position:0%_0%] [background-size:auto_auto] [background-repeat:repeat] [background-origin:padding-box] [background-clip:border-box] [background-attachment:scroll] bg-transparent flex-1 h-full min-w-0 outline-0 [border:0px] placeholder:uppercase" id="l-user" name="username" placeholder="Enter your username" autoComplete="username" autoCapitalize="off" spellCheck="false" /><svg className="flex-none h-[20px] opacity-100 w-[20px]" viewBox="0 0 28 24" fill="#c98a4b"><path d="M8 5a6 6 0 100 12A6 6 0 008 5zm0 3.4a2.6 2.6 0 110 5.2 2.6 2.6 0 010-5.2z" fillRule="evenodd" /><path d="M13 10h13v3.2h-2.2V17h-2.8v-3.8H18V17h-2.8v-3.8H13z" /></svg></div>
            <label htmlFor="l-pass" className="f text-[#e2bc88] block text-[16px] tracking-[0.4px] mt-[14px] mr-0 mb-[8px] ml-0 uppercase">Password</label>
            <div className="inp items-center flex gap-[12px] h-[56px] py-0 px-[16px]"><svg className="flex-none h-[20px] opacity-100 w-[20px]" viewBox="0 0 24 24" fill="#c98a4b"><path d="M7 10V8a5 5 0 0110 0v2h1a1 1 0 011 1v9a1 1 0 01-1 1H6a1 1 0 01-1-1v-9a1 1 0 011-1zm2.2 0h5.6V8a2.8 2.8 0 00-5.6 0z" fillRule="evenodd" /></svg><input className="bg-none [background-position:0%_0%] [background-size:auto_auto] [background-repeat:repeat] [background-origin:padding-box] [background-clip:border-box] [background-attachment:scroll] bg-transparent flex-1 h-full min-w-0 outline-0 [border:0px] placeholder:uppercase" id="l-pass" name="password" type={showPassword ? "text" : "password"} placeholder="Enter your password" autoComplete="current-password" /><button className="eye bg-none [background-position:0%_0%] [background-size:auto_auto] [background-repeat:repeat] [background-origin:padding-box] [background-clip:border-box] [background-attachment:scroll] bg-transparent cursor-pointer flex p-[2px] [border:0px]" type="button" id="l-eye" aria-label="show password" aria-pressed={showPassword} onClick={() => setShowPassword((visible) => !visible)}><svg className="flex-none h-[20px] opacity-100 w-[20px]" viewBox="0 0 28 22" fill="#c98a4b" width="26" height="20"><path d="M14 2C7.6 2 2.6 6.4 1 11c1.6 4.6 6.6 9 13 9s11.4-4.4 13-9C25.4 6.4 20.4 2 14 2zm0 14.2a5.2 5.2 0 110-10.4 5.2 5.2 0 010 10.4z" fillRule="evenodd" /><circle cx="14" cy="11" r="2.6" /></svg></button></div>
            <button className={BTN} id="l-btn" type="submit" disabled={pending}>{pending ? "AUTHENTICATING..." : "Sign In →"}</button>
          </form>
          <div className={twoFactor && !banned ? undefined : "hidden!"} id="l-step2">
            <label htmlFor="l-code" className="f text-[#e2bc88] block text-[16px] tracking-[0.4px] mt-[14px] mr-0 mb-[8px] ml-0 uppercase">Authenticator code</label>
            <div className="inp items-center flex gap-[12px] h-[56px] py-0 px-[16px]">
              <svg className="flex-none h-[20px] opacity-100 w-[20px]" viewBox="0 0 24 24" fill="#c98a4b">
                <path d="M7 10V8a5 5 0 0110 0v2h1a1 1 0 011 1v9a1 1 0 01-1 1H6a1 1 0 01-1-1v-9a1 1 0 011-1zm2.2 0h5.6V8a2.8 2.8 0 00-5.6 0z" fillRule="evenodd" />
              </svg>
              <input className="bg-none [background-position:0%_0%] [background-size:auto_auto] [background-repeat:repeat] [background-origin:padding-box] [background-clip:border-box] [background-attachment:scroll] bg-transparent flex-1 h-full min-w-0 outline-0 [border:0px] placeholder:uppercase" id="l-code" value={code} onChange={(event) => setCode(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void handleVerify(); }} inputMode="numeric" maxLength={8} placeholder="6-digit code" autoComplete="one-time-code" />
            </div>
            <button className={BTN} id="l-btn2" type="button" disabled={pending} onClick={() => void handleVerify()}>{pending ? "VERIFYING..." : "Verify →"}</button>
          </div>
          <div className="hidden!" id="l-gate" />
          <div className="text-[#ff9a8a] text-[13px] mt-[12px] min-h-[16px] text-center" id="l-err" role="alert">{error}</div>
          {mode === "maintenance" ? null : (
            <button type="button" className="mt-[10px] w-full cursor-pointer border-0 bg-transparent p-[6px] text-center text-[14px] text-[#f0c27d] underline underline-offset-4" onClick={() => setComplain(true)}>
              Any problem? Admin se complain karein
            </button>
          )}
          <div className="lfoot items-center text-[#b09068] flex text-[14px] gap-[12px] tracking-[1.2px] mt-[20px] pt-0 text-center uppercase [border:0px]">Dashboard 2026</div>
        </div>
      </div>
      {complain ? <Suspense fallback={null}><GuestComplaint onClose={() => setComplain(false)} /></Suspense> : null}
      <div className="hidden! min-h-screen" id="app">
        <ImportedHeader />
        <main className="my-0 mx-auto max-w-[720px] pt-[14px] pr-[12px] pb-[40px] pl-[12px]" id="view" />
      </div>
      <nav className="bnav hidden" id="bnav" />
      <div className="bg-none [background-position:0%_0%] [background-size:auto_auto] [background-repeat:repeat] [background-origin:padding-box] [background-clip:border-box] [background-attachment:scroll] bg-[#000000a6] inset-0 opacity-0 pointer-events-none fixed duration-200 z-40" id="veil" />
      <aside className="[background:linear-gradient(rgb(36,21,10),rgb(11,6,4))] bottom-0 flex flex-col overflow-y-auto pt-[calc(14px_+_env(safe-area-inset-top,0px))] pr-[12px] pb-[calc(14px_+_env(safe-area-inset-bottom,0px))] pl-[12px] fixed right-0 top-0 duration-250 w-[min(82vw,310px)] z-41 [border-left:2px_solid_rgb(228,173,109)]" id="drawer">
        <div className="me items-center flex gap-[10px] mb-[14px]">
          <div className="items-center [background:radial-gradient(rgb(58,36,18),rgb(18,10,5))] border-[1.5px] border-solid border-site-import-primary rounded-[50%] text-[#f0c27d] flex text-[17px] font-extrabold h-[40px] justify-center w-[40px]" id="d-av">U</div>
          <div>
            <b className="block text-[14px]" id="d-name">user</b>
            <span className="text-(--ok) text-[12px] font-bold" id="d-bal">$0.00</span>
          </div>
          <button className="x bg-none [background-position:0%_0%] [background-size:auto_auto] [background-repeat:repeat] [background-origin:padding-box] [background-clip:border-box] [background-attachment:scroll] bg-[#150c05] border-site-import-accent! rounded-[9px] cursor-pointer h-[32px] ml-auto w-[32px] [border:1px_solid_var(--line)]" id="d-x">
            <div className="ei p items-center bg-none [background-position:0%_0%] [background-size:auto_auto] [background-repeat:repeat] [background-origin:padding-box] [background-clip:border-box] [background-attachment:scroll] bg-transparent rounded-none inline-flex flex-none h-[20px] justify-center m-0 align-middle w-[20px] [border:0px]">
              <svg className="block fill-none h-full stroke-current w-full [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:2]" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </div>
          </button>
        </div>
        <nav id="d-nav" />
      </aside>
      <div className="bg-none [background-position:0%_0%] [background-size:auto_auto] [background-repeat:repeat] [background-origin:padding-box] [background-clip:border-box] [background-attachment:scroll] bg-[#1b100a] border-[1.5px] border-solid border-site-import-primary rounded-[12px] bottom-[calc(20px_+_env(safe-area-inset-bottom,0px))] text-[#fff4e0] text-[13px] left-1/2 max-w-[90vw] opacity-0 py-[11px] px-[16px] pointer-events-none fixed text-center duration-250 z-90" id="toast" />
      <div className="items-center bg-none [background-position:0%_0%] [background-size:auto_auto] [background-repeat:repeat] [background-origin:padding-box] [background-clip:border-box] [background-attachment:scroll] bg-[#000000b8] hidden! inset-0 justify-center p-[18px] fixed z-60" id="modal" />
    </>
  );
}

function ImportedHeader() {
  return (
    <header className="top items-center bg-none [background-position:0%_0%] [background-size:auto_auto] [background-repeat:repeat] [background-origin:padding-box] [background-clip:border-box] [background-attachment:scroll] bg-[#0c0703f0] flex gap-[10px] py-[10px] px-[12px] sticky top-0 z-20 [backdrop-filter:blur(10px)] [border-bottom:2px_solid_rgb(228,173,109)]">
      <div className="crown items-center [background:radial-gradient(rgb(58,36,18),rgb(18,10,5))] border-[1.5px] border-solid border-site-import-primary rounded-[11px] text-[#f0c27d] flex flex-none text-[18px] h-[36px] justify-center w-[36px]">
        <div className="ei p items-center bg-none [background-position:0%_0%] [background-size:auto_auto] [background-repeat:repeat] [background-origin:padding-box] [background-clip:border-box] [background-attachment:scroll] bg-transparent rounded-none inline-flex flex-none h-[22px] justify-center m-0 stroke-[#f0c27d] align-middle w-[22px] [border:0px]">
          <svg className="block fill-none h-full stroke-current w-full [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:2]" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z" />
          </svg>
        </div>
      </div>
      <div className="ttl [background:linear-gradient(rgb(248,213,150),rgb(217,146,74)_60%,rgb(168,98,42))_padding-box_text] text-transparent flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap" id="t-title">Admin Shops</div>
      <div className="pill items-center bg-none [background-position:0%_0%] [background-size:auto_auto] [background-repeat:repeat] [background-origin:padding-box] [background-clip:border-box] [background-attachment:scroll] bg-[#150c05] border-[1.5px] border-solid border-site-import-primary rounded-[10px] text-[#f0c27d] flex text-[13px] font-bold gap-[6px] py-[6px] px-[10px]">
        <div className="ei items-center [background:linear-gradient(145deg,rgb(74,47,24),rgb(26,15,7))] border border-solid border-site-import-primary rounded-[0.36em] inline-flex flex-none h-[min(1.6em,56px)] justify-center my-0 mx-[0.08em] w-[min(1.6em,56px)] [vertical-align:-0.36em]">
          <svg className="block fill-none h-[62%] stroke-[#ffe6bd] w-[62%] [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1.9]" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 7a2 2 0 0 1 2-2h12v4" />
            <path d="M4 7v11a2 2 0 0 0 2 2h14V9H6a2 2 0 0 1-2-2z" />
            <path d="M16 14.5h.01" />
          </svg>
        </div>
        <span id="t-bal">$0.00</span>
      </div>
      <button className="burger bg-none [background-position:0%_0%] [background-size:auto_auto] [background-repeat:repeat] [background-origin:padding-box] [background-clip:border-box] [background-attachment:scroll] bg-[#150c05] border-[1.5px] border-solid border-site-import-primary rounded-[10px] cursor-pointer h-[36px] w-[38px]" id="burger" aria-label="menu">
        <div className="ei p items-center bg-none [background-position:0%_0%] [background-size:auto_auto] [background-repeat:repeat] [background-origin:padding-box] [background-clip:border-box] [background-attachment:scroll] bg-transparent rounded-none inline-flex flex-none h-[20px] justify-center m-0 align-middle w-[20px] [border:0px]">
          <svg className="block fill-none h-full stroke-current w-full [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:2]" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </div>
      </button>
    </header>
  );
}
