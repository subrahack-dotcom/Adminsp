import { em } from "@/components/hosting/emoji";
import { Suspense, lazy, useState } from "react";

// The Design page is large (drag and drop), so it is fetched only when the admin opens it.
const DesignTab = lazy(() => import("@/components/hosting/bot-design").then((m) => ({ default: m.DesignTab })));

/** Admin → Bot Hosting: the design every new bot starts with. It is the bot owner's own Design page, pointed at the shop's default. */
export function DefaultBotDesign() {
  const [open, setOpen] = useState(false);
  return <>
    <div className="sec">Default design for new bots</div>
    <div className="note" style={{ marginBottom: 8 }}>Design the screens once here. Every bot created after you save starts with this design; its owner can still change it. Bots that already exist keep their own design until their owner presses reset on a screen, which brings back this design.</div>
    <button type="button" className="ib" aria-expanded={open} style={{ marginBottom: 10 }} onClick={() => setOpen(!open)}>{open ? "Close default design" : em("🎨 Open default design")}</button>
    {open ? <Suspense fallback={<div className="note">Loading…</div>}><DesignTab base="/hosted-bots/default-design" shared /></Suspense> : null}
  </>;
}
