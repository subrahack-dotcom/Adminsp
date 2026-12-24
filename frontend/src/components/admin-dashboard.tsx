import { useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import capturedCSS from "../../.site-import/captured.css?raw";
import { lockAdmin } from "@/lib/admin-auth.functions";
import { AdminProvider, PageHead, type PageId } from "@/components/admin/core";
import { UsersPage } from "@/components/admin/users";
import { AccountPage, ApiMonitorPage, AutoLoadHomeCard, DepositsPage, HomeStats, HostingPage, LogsPage, ManagersPage, PushHomeCard, SalesPage, SettingsPage } from "@/components/admin/more";
import { CustomPricesPage, ProductsPage, ResetPage, SourcesPage } from "@/components/admin/products";
import { AdminComplaintsPage, ComplaintsHomeCard, useUnreadComplaints } from "@/components/admin/complaints";
import { AdminNotificationsPage, NotificationsHomeCard } from "@/components/admin/notifications";
import { NotificationBell, NotificationPopups } from "@/components/user-notifications";
import { AdminPresetsPage } from "@/components/admin/presets";
import { OrderHistory } from "./order-history";

const PAGES: PageId[] = ["a-home", "a-users", "a-prod", "a-keys", "a-dep", "a-host", "a-mgr", "a-api", "a-src", "a-reset", "a-set", "a-log", "a-acct", "a-cp", "a-comp", "a-notif", "a-presets"];

// Screens show only real data from the owner's server; a screen that is not wired yet says so instead of showing samples.
function PageView({ page, name, tiles }: { page: PageId; name: string; tiles: string }) {
  if (page === "a-home") {
    return (
      <>
        <div className="hero"><div><span className="mut">Welcome back</span><b>{name}</b></div></div>
        <div className="sec">CONTROL CENTER</div>
        <ComplaintsHomeCard />
        <NotificationsHomeCard />
        <AutoLoadHomeCard />
        <PushHomeCard />
        <HomeStats />
        <OrderHistory admin />
        <div dangerouslySetInnerHTML={{ __html: tiles }} />
      </>
    );
  }
  if (page === "a-users") return <UsersPage />;
  if (page === "a-prod") return <ProductsPage />;
  if (page === "a-src") return <SourcesPage />;
  if (page === "a-reset") return <ResetPage />;
  if (page === "a-cp") return <CustomPricesPage />;
  if (page === "a-keys") return <SalesPage />;
  if (page === "a-dep") return <DepositsPage />;
  if (page === "a-host") return <HostingPage />;
  if (page === "a-mgr") return <ManagersPage />;
  if (page === "a-api") return <ApiMonitorPage />;
  if (page === "a-set") return <SettingsPage />;
  if (page === "a-log") return <LogsPage />;
  if (page === "a-acct") return <AccountPage />;
  if (page === "a-comp") return <AdminComplaintsPage />;
  if (page === "a-notif") return <AdminNotificationsPage />;
  if (page === "a-presets") return <AdminPresetsPage />;
  return <PageHead page={page} />;
}

// The rest of the menu is the saved original markup; complaints are new, so this one entry is drawn here.
function ComplaintsMenuItem({ on, open }: { on: boolean; open: () => void }) {
  const unread = useUnreadComplaints();
  return <button className={on ? "mi on" : "mi"} aria-current={on ? "page" : undefined} onClick={open}><i aria-hidden="true">📣</i>Complaints{unread ? <span className="bd">{unread}</span> : null}</button>;
}

/**
 * The saved original menus are plain markup, so one listener on their container finds which entry was tapped.
 * The entries themselves are real buttons/links (keyboard and screen readers reach them); the container only listens.
 */
function useClicksInside<T extends HTMLElement>(onClick: (target: Element) => void) {
  const ref = useRef<T>(null);
  const latest = useRef(onClick);
  useEffect(() => { latest.current = onClick; });
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const listen = (event: MouseEvent) => { if (event.target instanceof Element) latest.current(event.target); };
    node.addEventListener("click", listen);
    return () => node.removeEventListener("click", listen);
  }, []);
  return ref;
}

const dashboardRoute = getRouteApi("/dashboard");

export function AdminDashboardLayout() {
  const data = dashboardRoute.useLoaderData();
  const [current, setCurrent] = useState<PageId>("a-home");
  // The saved original menus have no entry for the newer pages (Complaints, Send Notification, Presets); they fall back to the home menu.
  const bottomNav: Record<string, string | undefined> = data.bottomNavigation;
  const drawerNav: Record<string, string | undefined> = data.navigation;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [signOutError, setSignOutError] = useState("");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const lock = useServerFn(lockAdmin);

  useEffect(() => {
    document.body.classList.add("sa");
    return () => document.body.classList.remove("sa");
  }, []);

  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty("--wm-main", data.wmMain);
    root.setProperty("--wm-price", data.wmPrice);
    return () => {
      root.removeProperty("--wm-main");
      root.removeProperty("--wm-price");
    };
  }, [data.wmMain, data.wmPrice]);

  useEffect(() => {
    if (!drawerOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [drawerOpen]);

  function openPage(id: string) {
    const page = PAGES.find((candidate) => candidate === id) ?? "a-home";
    setCurrent(page);
    setDrawerOpen(false);
    window.scrollTo(0, 0);
  }

  const viewRef = useClicksInside<HTMLElement>((target) => {
    const destination = target.closest<HTMLElement>("[data-go]")?.dataset["go"];
    if (destination) openPage(destination);
  });

  const drawerNavRef = useClicksInside<HTMLElement>((target) => {
    const destination = target.closest<HTMLElement>("[data-p]")?.dataset["p"];
    if (!destination) return;
    if (destination === "logout") {
      void handleSignOut();
      return;
    }
    openPage(destination);
  });

  const bottomNavRef = useClicksInside<HTMLElement>((target) => {
    const destination = target.closest<HTMLElement>("[data-b]")?.dataset["b"];
    if (!destination) return;
    if (destination === "menu") setDrawerOpen(true);
    else openPage(destination);
  });

  async function handleSignOut() {
    setSignOutError("");
    try {
      await lock();
      await queryClient.cancelQueries();
      queryClient.clear();
      await navigate({ to: "/", replace: true });
    } catch {
      setSignOutError("Unable to sign out. Check your connection and try Logout again.");
    }
  }

  return (
    <>
      <style>{capturedCSS + "\nhtml, body { line-height: normal; }"}</style>
      <AdminProvider connected={data.connected} role={data.role} icons={data.icons} titles={data.titles} go={openPage}>
      <div id="app">
        <header className="top">
          <div className="crown">
            <span className="ei p">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z" /></svg>
            </span>
          </div>
          <div className="ttl" id="t-title">{data.title}</div>
          <div className="pill">
            <span className="ei">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7a2 2 0 0 1 2-2h12v4" /><path d="M4 7v11a2 2 0 0 0 2 2h14V9H6a2 2 0 0 1-2-2z" /><path d="M16 14.5h.01" /></svg>
            </span>{" "}
            <span id="t-bal">{data.connected ? "Online" : "Offline"}</span>
          </div>
          {data.role === "admin" ? <NotificationBell /> : null}
          <button className="burger" id="burger" aria-label="menu" aria-expanded={drawerOpen} onClick={() => setDrawerOpen(true)}>
            <span className="ei p">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
            </span>
          </button>
        </header>
        <main
          id="view"
          data-pg={current}
          ref={viewRef}
        >
          <PageView page={current} name={data.name} tiles={data.tiles} />
        </main>
      </div>

      <nav
        className="bnav"
        id="bnav"
        aria-label="Primary navigation"
        ref={bottomNavRef}
        dangerouslySetInnerHTML={{ __html: bottomNav[current] ?? bottomNav["a-home"] ?? "" }}
      />
      <div id="veil" role="presentation" className={drawerOpen ? "on" : ""} onClick={() => setDrawerOpen(false)} />
      <aside id="drawer" className={drawerOpen ? "on" : ""} aria-label="Admin menu" aria-hidden={!drawerOpen}>
        <div className="me">
          <div className="av" id="d-av">{data.avatar}</div>
          <div><b id="d-name">{data.name}</b><span id="d-bal">{data.title}</span></div>
          <button className="x" id="d-x" aria-label="Close menu" onClick={() => setDrawerOpen(false)}>
            <span className="ei p">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </span>
          </button>
        </div>
        {data.role === "admin" ? <ComplaintsMenuItem on={current === "a-comp"} open={() => openPage("a-comp")} /> : null}
        {data.role === "admin" ? <button className={current === "a-notif" ? "mi on" : "mi"} aria-current={current === "a-notif" ? "page" : undefined} onClick={() => openPage("a-notif")}><i aria-hidden="true">🔔</i>Send Notification</button> : null}
        {data.role === "admin" ? <button className={current === "a-presets" ? "mi on" : "mi"} aria-current={current === "a-presets" ? "page" : undefined} onClick={() => openPage("a-presets")}><i aria-hidden="true">🏷</i>Presets</button> : null}
        <nav
          id="d-nav"
          ref={drawerNavRef}
          dangerouslySetInnerHTML={{ __html: drawerNav[current] ?? (drawerNav["a-home"] ?? "").replace('class="mi on"', 'class="mi"') }}
        />
        {signOutError && <p role="alert">{signOutError}</p>}
      </aside>
      {/* The main admin sees what the automatic Load found as a pop-up too, like a shop user sees theirs. */}
      {data.role === "admin" ? <NotificationPopups /> : null}
      </AdminProvider>
    </>
  );
}
