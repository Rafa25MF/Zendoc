export function MaterialsDashboard({ rows = [] }) {
  return (
    <div className="rounded-xl border p-4">
      {rows.map((m) => (
        <div key={m.id} className="flex justify-between py-2 border-b border-slate-100">
          <span>{m.name}</span>
          <span className={Number(m.quantity) <= Number(m.min_quantity) ? 'text-red-600' : ''}>{m.quantity}</span>
        </div>
      ))}
    </div>
  );
}

