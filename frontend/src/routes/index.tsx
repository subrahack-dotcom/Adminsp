import { createFileRoute, redirect } from "@tanstack/react-router";
import { LoginPage } from "@/components/login-page";
import { getSignInPage } from "@/lib/admin-auth.functions";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Admin Shops" },
      { name: "description", content: "Sign in to the Admin Shops dashboard." },
      { property: "og:title", content: "Admin Shops" },
      { property: "og:description", content: "Sign in to the Admin Shops dashboard." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  // Still signed in (the 7-day session): open the dashboard, never the sign-in form.
  loader: async () => {
    const page = await getSignInPage();
    if (page.signedIn) throw redirect({ to: "/dashboard" });
    return page;
  },
  component: Index,
});

function Index() {
  const status = Route.useLoaderData();
  return <LoginPage mode={status.maintenance ? "closed" : "normal"} message={status.message} connected={status.connected} />;
}
