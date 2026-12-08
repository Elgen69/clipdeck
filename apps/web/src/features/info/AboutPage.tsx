import { useEffect } from "react";
import { useRoute } from "../../lib/router";
import "./info.css";

export default function AboutPage() {
  const route = useRoute();

  useEffect(() => {
    if (route.param === "terms") {
      const el = document.getElementById("terms");
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [route.param]);

  return (
    <div className="page">
      <h1 className="page-title">about</h1>

      <section className="section">
        <div className="section-title">what this app is</div>
        <div className="info-body">
          <p>
            a local-first media downloader, lossless container remuxer, and custom keyboard-driven video player.
            paste a link from any supported site, save it cleanly without ads or clutter, and watch it immediately
            with fine playback speed, custom skip intervals, zoom, and pan.
          </p>
        </div>
      </section>

      <section className="section">
        <div className="section-title">how it works</div>
        <div className="info-body">
          <p>
            all media extraction and container processing run directly on your computer through local{" "}
            <kbd>yt-dlp</kbd> and <kbd>ffmpeg</kbd> binaries orchestrated by the typescript api server.
          </p>
          <p>
            downloaded media files are saved into the <kbd>media/</kbd> directory and indexed in a local{" "}
            <kbd>sqlite</kbd> catalog (with pluggable storage, database, and optional vector index interfaces
            ready for external databases later). fragmented mp4 streams are automatically remuxed with{" "}
            <kbd>-c copy -movflags +faststart</kbd> so scrubbing works right away.
          </p>
        </div>
      </section>

      <section id="terms" className="section terms-anchor">
        <div className="section-title">terms &amp; ethics of use</div>
        <ul className="info-list">
          <li>only download and keep media that you own, have permission to save, or have a lawful right to access.</li>
          <li>respect the terms of service, licensing, and copyright rules of the platforms and creators you use.</li>
          <li>
            this software provides technical format compatibility and local playback tooling only; you are responsible
            for how you use it.
          </li>
        </ul>
      </section>

      <section className="section">
        <div className="section-title">privacy</div>
        <div className="info-body">
          <p>
            everything stays on this machine. there are no user accounts, no telemetry, no analytics scripts, and no
            third-party relay servers collecting your links or watch history. preferences and playback positions stay
            in your local browser storage and local database.
          </p>
        </div>
      </section>

      <section className="section">
        <div className="section-title">credits &amp; open source</div>
        <ul className="info-list">
          <li>
            <strong>yt-dlp</strong> — universal media extraction engine
          </li>
          <li>
            <strong>ffmpeg / ffprobe</strong> — stream merging, audio conversion, and lossless remuxing
          </li>
          <li>
            <strong>react &amp; vite</strong> — frontend ui and fast local build tooling
          </li>
          <li>
            interface inspired by <strong>cobalt.tools</strong> (AGPL-3.0); built independently from scratch with no code or artwork copied.
          </li>
        </ul>
      </section>
    </div>
  );
}
