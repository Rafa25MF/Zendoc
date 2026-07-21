export function ToothHistoryPanel({ entries = [] }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <h4 className="font-semibold mb-3">Historico</h4>
      <div className="space-y-2">
        {entries.length === 0 && <p className="text-sm text-slate-500">Sem registros.</p>}
        {entries.map((item, idx) => (
          <div key={`${item.tooth_number}-${idx}`} className="rounded-lg border border-slate-100 px-3 py-2 text-sm">
            <strong>Dente {item.tooth_number}</strong> - {item.procedure} - {item.date}
            {item.notes ? <p className="text-slate-500">{item.notes}</p> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

