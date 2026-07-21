export function ReportsSecretaria({ cards }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
      {(cards || []).map((c) => <article key={c.id} className="rounded-xl border p-4"><h4>{c.label}</h4><strong>{c.value}</strong></article>)}
    </div>
  );
}

