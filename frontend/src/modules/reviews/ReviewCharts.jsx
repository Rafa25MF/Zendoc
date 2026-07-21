export function ReviewCharts({ summary }) {
    if (!summary) return null;
    return (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
                <p className="text-xs uppercase tracking-wide text-slate-400 font-semibold">Média</p>
                <p className="text-2xl font-bold text-slate-800 mt-2">{Number(summary.avg_rating || 0).toFixed(2)}</p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
                <p className="text-xs uppercase tracking-wide text-slate-400 font-semibold">Total</p>
                <p className="text-2xl font-bold text-slate-800 mt-2">{Number(summary.total || 0)}</p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
                <p className="text-xs uppercase tracking-wide text-slate-400 font-semibold">Pendentes</p>
                <p className="text-2xl font-bold text-amber-600 mt-2">{Number(summary.by_status?.pending || 0)}</p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
                <p className="text-xs uppercase tracking-wide text-slate-400 font-semibold">Sinalizadas</p>
                <p className="text-2xl font-bold text-red-600 mt-2">{Number(summary.by_status?.flagged || 0)}</p>
            </div>
        </div>
    );
}
