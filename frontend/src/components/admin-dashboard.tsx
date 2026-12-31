import { useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { PAGE_ICONS } from "@/components/admin/page-icons";
import { lazy, Suspense, useCallback, useEffect, type ComponentType } from "react";
import { lockAdmin } from "@/lib/admin-auth.functions";
import { ADMIN_PAGES, AdminProvider, useAdmin, type PageId } from "@/components/admin/core";
import { useUnreadComplaints } from "@/components/admin/complaints";
import { HomePage } from "@/components/admin/home";
import { NotificationBell, NotificationPopups } from "@/components/user-notifications";
import { SampleBar } from "@/components/sample-bar";
import { Shell, type MenuGroup, type MenuItem } from "@/components/shell";

// Every page but the first loads when it is opened, so the dashboard itself opens fast.
const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));
const more = () => import("@/components/admin/more");
const products = () => import("@/components/admin/products");
const users = () => import("@/components/admin/users");
const pricing = () => import("@/components/admin/pricing");
const VIEWS: Record<Exclude<PageId, "a-home">, ComponentType> = {
  "a-users": page(users, "UsersPage"),
  "a-prod": page(products, "ProductsPage"),
  "a-reset": page(products, "ResetPage"),
  "a-cp": page(products, "CustomPricesPage"),
  "a-price": page(pricing, "PricingPage"),
  "a-src": page(() => import("@/components/admin/suppliers"), "SuppliersPage"),
  "a-keys": page(more, "SalesPage"),
  "a-dep": page(more, "DepositsPage"),
  "a-host": page(more, "HostingPage"),
  "a-mgr": page(more, "ManagersPage"),
  "a-api": page(more, "ApiMonitorPage"),
  "a-set": page(more, "SettingsPage"),
  "a-log": page(more, "LogsPage"),
  "a-acct": page(more, "AccountPage"),
  "a-comp": page(() => import("@/components/admin/complaints"), "AdminComplaintsPage"),
  "a-notif": page(() => import("@/components/admin/notifications"), "AdminNotificationsPage"),
  "a-ai": page(() => import("@/components/admin/assistant"), "AssistantPage"),
};
const isPage = (id: string | undefined): id is PageId => id !== undefined && id in ADMIN_PAGES;

const entry = (id: PageId, label = ADMIN_PAGES[id].title): MenuItem => ({ id, label, icon: PAGE_ICONS[id] });
/** Only the main admin sees these; the server refuses them to managers anyway. */
const MAIN_ONLY: string[] = ["a-ai", "a-price", "a-src", "a-comp", "a-notif", "a-mgr"];
const MENU: MenuGroup[] = [
  { items: [entry("a-home"), entry("a-ai")] },
  { title: "Selling", items: [entry("a-price"), entry("a-prod"), entry("a-src"), entry("a-keys")] },
  { title: "Customers", items: [entry("a-users"), entry("a-dep"), entry("a-cp"), entry("a-comp"), entry("a-notif")] },
  { title: "Telegram", items: [entry("a-host")] },
  { title: "System", items: [entry("a-set"), entry("a-reset"), entry("a-api"), entry("a-mgr"), entry("a-log"), entry("a-acct")] },
];

const dashboardRoute = getRouteApi("/dashboard");

function Frame({ current }: { current: PageId }) {
  const data = dashboardRoute.useLoaderData();
  const { go, role } = useAdmin();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const lock = useServerFn(lockAdmin);
  const unread = useUnreadComplaints();
  const main = role === "admin";
  const allowed = (item: MenuItem) => main || !MAIN_ONLY.includes(item.id);
  const groups = MENU.map((g) => ({ ...g, items: g.items.filter(allowed).map((item) => (item.id === "a-comp" && unread ? { ...item, badge: unread } : item)) }));
  // The bottom bar's pages are fetched once the first screen has settled, so the first tap on them does not wait.
  useEffect(() => {
    const timer = setTimeout(() => { void Promise.allSettled([users(), main ? pricing() : products(), more()]); }, 1500);
    return () => clearTimeout(timer);
  }, [main]);
  const View = current === "a-home" ? HomePage : VIEWS[current];
  return (
    <Shell title={data.title} name={data.name} avatar={data.avatar} line={data.connected ? (main ? "Main admin" : "Manager") : "Server offline"} menuLabel="Admin menu" groups={groups} current={current} go={go}
      bottom={[entry("a-home"), entry("a-users"), main ? entry("a-price") : entry("a-prod"), entry("a-keys", "Orders")]}
      top={main ? <NotificationBell /> : null}
      banner={data.sample ? <SampleBar /> : null}
      signOut={async () => { if (!data.sample) await lock(); await queryClient.cancelQueries(); queryClient.clear(); await navigate({ to: "/", replace: true }); }}>
      <Suspense fallback={<div className="skeleton" role="status" aria-label="Loading"><i /><i /><i /></div>}><View /></Suspense>
    </Shell>
  );
}

export function AdminDashboardLayout() {
  const data = dashboardRoute.useLoaderData();
  const { page: asked } = dashboardRoute.useSearch();
  const navigate = useNavigate();
  const go = useCallback((id: string) => { void navigate({ to: "/dashboard", search: id === "a-home" || !isPage(id) ? {} : { page: id } }); }, [navigate]);
  return (
    <AdminProvider connected={data.connected} role={data.role} sample={data.sample} go={go}>
      <Frame current={isPage(asked) ? asked : "a-home"} />
      {/* The main admin sees what the automatic Load found as a pop-up too, like a shop user sees theirs. */}
      {data.role === "admin" ? <NotificationPopups /> : null}
    </AdminProvider>
  );
}
