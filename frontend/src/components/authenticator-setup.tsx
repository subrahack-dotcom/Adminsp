import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { AUTHENTICATOR_PLAY_STORE, authenticatorLink } from "@/lib/authenticator-links";

export function AuthenticatorSetup({ uri }: { uri: string }) {
  const [appLink, setAppLink] = useState(uri);
  useEffect(() => { setAppLink(authenticatorLink(uri, navigator.userAgent)); }, [uri]);
  return (
    <div style={{ margin: "14px 0" }}>
      <div style={{ background: "white", borderRadius: 12, padding: 12, width: "fit-content", maxWidth: "100%", margin: "0 auto 12px" }}>
        <QRCodeSVG value={uri} size={200} marginSize={4} level="M" role="img" aria-label="Authenticator setup QR code" style={{ display: "block", maxWidth: "100%", height: "auto" }} />
      </div>
      <div className="note" style={{ marginBottom: 10 }}>Scan this QR with your authenticator on another device, or tap OPEN APP on this phone.</div>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <a className="ss-line acct-open" href={appLink}>OPEN APP</a>
        <a className="ss-line acct-open" href={AUTHENTICATOR_PLAY_STORE} target="_blank" rel="noopener noreferrer">INSTALL APP</a>
      </div>
      <div className="note" style={{ marginTop: 8 }}>On Android, OPEN APP opens Google Authenticator or its Play Store page. After installing, return here and tap OPEN APP again.</div>
    </div>
  );
}