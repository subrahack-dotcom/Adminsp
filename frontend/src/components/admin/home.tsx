import { PAGE_ICONS } from "./page-icons";
import { Ic, PageIcon } from "@/components/icon";
import { Box, Coins, Hourglass, KeyRound, Megaphone, TrendingUp, Users, Wallet, Zap } from "lucide-react";
import { OrderHistory } from "../order-history";
import { useUnreadComplaints } from "./complaints";
import { ListState, money, useAdmin, useAdminQuery } from "./core";
import { AutoLoadHomeCard, PushHomeCard } from "./more";
import { usePricing } from "./pricing";

type Today = { totalUsers: number; totalProducts: number; salesTodayCents: string; salesToday: number; depositedTodayCents: string; pendingDeposits: number; activeToday: number; stockLeft: number;
  /** Sales minus supplier cost and seller bonuses. Main admin only; a server older than 2026-12-25.profit-1 does not send it. */
  profitTodayCents?: string;
  /** The same over every sale so far; from a server of 2026-12-26.profit-1 or newer. */
  profitCents?: string };

/** The admin's first screen: today's money, what waits for them, and the two switches they use most. */
export function HomePage() {
  const { go, role } = useAdmin();
  const main = role === "admin";
  const stats = useAdminQuery<Today>("/dashboard");
  const pricing = usePricing(main);
  const complaints = useUnreadComplaints();
  const s = stats.data;
  return (
    <>
      <header className="page-head"><h1><PageIcon icon={PAGE_ICONS["a-home"]} />Today</h1></header>
      <ListState query={stats} empty={false} emptyTitle="" />
      {s ? (
        <div className="kpis" data-testid="home-stats">
          <button className="kpi main" onClick={() => go("a-keys")}><span><Zap aria-hidden="true" />Sales today</span><b>{money(s.salesTodayCents)}</b><small>{s.salesToday} key{s.salesToday === 1 ? "" : "s"} sold</small></button>
          {s.profitTodayCents === undefined ? null : <button className="kpi gain" onClick={() => go("a-keys")}><span><TrendingUp aria-hidden="true" />Profit today</span><b>{money(s.profitTodayCents)}</b><small>after supplier cost</small></button>}
          {s.profitCents === undefined ? null : <button className="kpi gain" onClick={() => go("a-keys")}><span><Coins aria-hidden="true" />Total profit</span><b>{money(s.profitCents)}</b><small>all sales, after supplier cost</small></button>}
          <button className="kpi" onClick={() => go("a-dep")}><span><Wallet aria-hidden="true" />Deposits today</span><b>{money(s.depositedTodayCents)}</b></button>
          <button className={s.pendingDeposits ? "kpi wait" : "kpi"} onClick={() => go("a-dep")}><span><Hourglass aria-hidden="true" />Deposits waiting</span><b>{s.pendingDeposits}</b></button>
          <button className="kpi" onClick={() => go("a-users")}><span><Users aria-hidden="true" />Users</span><b>{s.totalUsers}</b></button>
          <button className="kpi" onClick={() => go("a-prod")}><span><Box aria-hidden="true" />Products</span><b>{s.totalProducts}</b></button>
          {main ? <button className={complaints ? "kpi wait" : "kpi"} onClick={() => go("a-comp")}><span><Megaphone aria-hidden="true" />New complaints</span><b>{complaints}</b></button> : null}
          <button className="kpi" onClick={() => go("a-prod")}><span><KeyRound aria-hidden="true" />Own keys left</span><b>{s.stockLeft}</b></button>
        </div>
      ) : null}
      {pricing.data && !pricing.data.default ? <div className="callout"><b>Set your default margin</b><span className="note">One margin for User, Reseller and Pro Reseller prices everything. Your current prices stay until you save it.</span><button className="btn sm" onClick={() => go("a-price")}><Ic n="tag" /> Open pricing</button></div> : null}
      <OrderHistory admin />
      {main ? <><h2 className="sec">Quick controls</h2><AutoLoadHomeCard /><PushHomeCard /></> : null}
    </>
  );
}
