import { CHANGELOG } from "./content";
import "./info.css";

export default function UpdatesPage() {
  const ordered = [...CHANGELOG].sort((a, b) => b.date.localeCompare(a.date));

  return (
    <div className="page">
      <h1 className="page-title">updates</h1>

      {ordered.map((entry) => (
        <article key={entry.version} className="section">
          <div className="update-head">
            <div className="update-version">
              v{entry.version} — {entry.title}
            </div>
            <div className="update-date">{entry.date}</div>
          </div>
          <ul className="info-list">
            {entry.notes.map((note, idx) => (
              <li key={idx}>{note}</li>
            ))}
          </ul>
        </article>
      ))}
    </div>
  );
}
