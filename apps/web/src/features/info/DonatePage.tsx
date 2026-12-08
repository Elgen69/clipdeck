import { useState } from "react";
import { DONATE_LINKS } from "./content";
import "./info.css";

export default function DonatePage() {
  const [copied, setCopied] = useState(false);

  const shareOrigin = typeof window !== "undefined" ? window.location.origin : "";

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(shareOrigin);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard blocked */
    }
  };

  return (
    <div className="page">
      <h1 className="page-title">donate</h1>

      <div className="section">
        <div className="section-title">support development</div>
        <div className="section-desc" style={{ marginBottom: 0 }}>
          this project is free, local-first, and ad-free. if it saves you time, you can support maintenance or share it
          with friends. update the placeholder links in <kbd>apps/web/src/features/info/content.ts</kbd> whenever you
          are ready to publish.
        </div>
      </div>

      <div className="info-links-grid">
        {DONATE_LINKS.map((link) => (
          <div key={link.label} className="donate-card">
            <div>
              <div className="donate-card-head">
                <div className="section-title" style={{ marginBottom: 0 }}>
                  {link.label}
                </div>
                {link.isPlaceholder && <span className="todo-tag">TODO</span>}
              </div>
              <div className="section-desc" style={{ marginTop: 6, marginBottom: 0 }}>
                {link.note}
              </div>
            </div>

            {link.isPlaceholder ? (
              <button type="button" className="btn sm" disabled title="Replace placeholder URL in content.ts">
                link not set yet
              </button>
            ) : (
              <a className="btn sm primary" href={link.url} target="_blank" rel="noreferrer">
                open {link.label} →
              </a>
            )}
          </div>
        ))}
      </div>

      <div className="section">
        <div className="section-title">share this app</div>
        <div className="section-desc">copy the app address to open on another tab or device on your network.</div>
        <div className="share-row">
          <div className="share-origin">{shareOrigin}</div>
          <button type="button" className="btn primary" onClick={handleShare}>
            {copied ? "copied!" : "share this app"}
          </button>
        </div>
      </div>
    </div>
  );
}
