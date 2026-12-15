import { createFileRoute, redirect } from "@tanstack/react-router";
import { LoginPage } from "@/components/login-page";
import { getLoginStatus } from "@/lib/admin-auth.functions";

// Admin-only sign-in that exists only while maintenance is on.
export const Route = createFileRoute("/maintenance")({
  head: () => ({ meta: [
    { title: "Maintenance | Admin Shops" },
    { name: "description", content: "Admin sign-in during shop maintenance." },
    { property: "og:title", content: "Maintenance | Admin Shops" },
    { property: "og:description", content: "Admin sign-in during shop maintenance." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "robots", content: "noindex" },
  ] }),
  loader: async () => {
    const status = await getLoginStatus();
    if (!status.maintenance) throw redirect({ to: "/" });
    return status;
  },
  component: MaintenancePage,
});

function MaintenancePage() {
  const status = Route.useLoaderData();
  return <LoginPage mode="maintenance" message={status.message} />;
}
