import { ApiError, Ei, useAdmin, useAdminQuery, when } from "@/components/admin/core";
import { deviceName, placeText, type Device } from "@/lib/devices";

/** Account & Security: the user's own open sign-ins. The server never lists a session the admin opened with Secure Access. */
export function DevicesCard() {
  const { connected } = useAdmin();
  const list = useAdminQuery<{ data: Device[] }>("/sessions");
  const rows = list.data?.data ?? [];
  const waiting = list.error instanceof ApiError && list.error.status === 404;
  return (
    <div className="card acct-card" data-testid="devices">
      <h3><Ei n="user" /> Logged-in devices</h3>
      <div className="note acct-note" style={{ marginTop: 0 }}>Every device that is signed in to your account right now. If you do not recognise one, change your password: the other devices are signed out.</div>
      {!connected ? null : list.isLoading ? <div className="note acct-note" role="status">Loading…</div>
        : waiting ? <div className="note acct-note">This list appears after the next server update.</div>
        : list.error ? <div className="note acct-note">The list could not be loaded. Try again.</div>
        : !rows.length ? <div className="note acct-note">No signed-in devices to show.</div> : null}
      {rows.map((device) => (
        <div key={device.id} data-testid="device" style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid rgba(228,173,109,.18)" }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <b style={{ fontSize: 13.5, minWidth: 0, overflowWrap: "anywhere" }}>{deviceName(device.user_agent)}</b>
            {device.current ? <span className="tag g">THIS DEVICE</span> : null}
          </div>
          <div className="note acct-note" style={{ marginTop: 4 }}>📍 {placeText(device)}{device.ip ? ` · ${device.ip}` : ""}</div>
          <div className="note acct-note" style={{ marginTop: 2 }}>Signed in {when(device.created_at)} · Last active {when(device.last_seen_at)}</div>
        </div>
      ))}
    </div>
  );
}
