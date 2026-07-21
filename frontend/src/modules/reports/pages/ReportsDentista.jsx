export function ReportsDentista({ metrics }) {
  return <div className="rounded-xl border p-4">Atendimentos mes: <strong>{metrics?.atendimentos_mes || 0}</strong></div>;
}

