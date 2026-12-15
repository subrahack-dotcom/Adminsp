import { createFileRoute, Link, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { getAdminDashboardData } from "@/lib/admin-auth.functions";
import { readDashboard } from "@/lib/dashboard-loading";

export const Route = createFileRoute("/dashboard")({
  loader: () => readDashboard(() => getAdminDashboardData()),
  pendingComponent: () => (
    <div className="flex min-h-screen items-center justify-center bg-background text-foreground" role="status">
      Loading dashboard…
    </div>
  ),
  errorComponent: DashboardLoadError,
  notFoundComponent: () => (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background text-foreground">
      <h1>Dashboard not found</h1>
      <Link to="/">Back to sign in</Link>
    </div>
  ),
  head: () => ({
    meta: [
      { title: "Dashboard | Admin Shops" },
      { name: "description", content: "Manage shops, products, orders, and customers in Admin Shops." },
      { property: "og:title", content: "Dashboard | Admin Shops" },
      { property: "og:description", content: "Manage shops, products, orders, and customers in Admin Shops." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: DashboardPage,
});

// Each role downloads only its own dashboard: a shop user's browser never loads the admin screens, and loads less.
const AdminDashboardLayout = lazy(() => import("@/components/admin-dashboard").then((m) => ({ default: m.AdminDashboardLayout })));
const UserDashboard = lazy(() => import("@/components/user-dashboard").then((m) => ({ default: m.UserDashboard })));
const DashboardLoading = () => (
  <div className="flex min-h-screen items-center justify-center bg-background text-foreground" role="status">
    Loading dashboard…
  </div>
);

function DashboardPage() {
  const data = Route.useLoaderData();
  return <Suspense fallback={<DashboardLoading />}>{data.role === "user" ? <UserDashboard /> : <AdminDashboardLayout />}</Suspense>;
}

function DashboardLoadError({ reset }: ErrorComponentProps) {
  const router = useRouter();
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 text-foreground">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold">Dashboard couldn’t load</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The connection was interrupted. Try again, or return to sign in.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            className="rounded-md bg-primary px-4 py-2 text-primary-foreground"
            onClick={async () => {
              await router.invalidate();
              reset();
            }}
          >
            Try again
          </button>
          <Link to="/" className="rounded-md border border-input px-4 py-2">
            Back to sign in
          </Link>
        </div>
      </div>
    </div>
  );
}
