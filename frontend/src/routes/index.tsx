import { createFileRoute } from "@tanstack/react-router";
import { LoginPage } from "@/components/login-page";
import { getLoginStatus } from "@/lib/admin-auth.functions";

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
  loader: () => getLoginStatus(),
  component: Index,
});

function Index() {
  const status = Route.useLoaderData();
  return <LoginPage mode={status.maintenance ? "closed" : "normal"} message={status.message} />;
}
