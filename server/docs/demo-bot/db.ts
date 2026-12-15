// Database client. Uses the service role key, so keep this code on the server only.
import { createClient } from "@supabase/supabase-js";

import type { Database } from "./db-types";

const url = process.env["SUPABASE_URL"];
const key = process.env["SUPABASE_SERVICE_ROLE_KEY"];
if (!url || !key) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (see .env.example)");

export const db = createClient<Database>(url, key, {
  auth: { persistSession: false, autoRefreshToken: false },
});
