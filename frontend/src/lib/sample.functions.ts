import { redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { backendUrl } from "./admin-backend.server";
import { readSample, type SampleResult } from "./sample.server";

const view = z.enum(["admin", "seller"]);

// Public on purpose: both answer only made-up data, and refuse as soon as this website has a real shop server.
export const getSampleDashboard = createServerFn({ method: "GET" })
  .inputValidator((data) => z.object({ view }).parse(data))
  .handler(({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    if (backendUrl()) throw redirect({ to: "/" });
    const admin = data.view === "admin", name = admin ? "admin" : "sample_seller";
    return {
      title: "Admin Shops", name, role: admin ? "admin" : "user", avatar: name.slice(0, 1).toUpperCase(), watermark: "none",
      connected: true, secureAccess: false, apiBase: "https://your-server.example/api/v1", sample: data.view,
    };
  });

export const sampleApi = createServerFn({ method: "POST" })
  .inputValidator((data) => z.object({ view, method: z.string().max(10), path: z.string().max(200), query: z.record(z.string().max(40), z.string().max(200)).optional(), body: z.unknown().optional() }).parse(data))
  .handler(async ({ data }): Promise<SampleResult> => {
    setResponseHeader("Cache-Control", "private, no-store");
    if (backendUrl()) return { ok: false, status: 401, error: "Sign in again." };
    return readSample(data);
  });
