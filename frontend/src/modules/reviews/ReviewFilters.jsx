export function ReviewFilters({ filters, onChange, onExport }) {
    const update = (key, value) => {
        onChange?.({ ...filters, [key]: value });
    };

    return (
        <div className="bg-white p-4 md:p-5 rounded-2xl shadow-sm border border-slate-200">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                <div>
                    <h3 className="text-lg font-semibold text-slate-800">Avaliações</h3>
                    <p className="text-sm text-slate-500 mt-1">Filtre por período, nota e status.</p>
                </div>
                <div className="flex flex-col sm:flex-row gap-3">
                    <input
                        className="h-10 rounded-lg border border-slate-300 px-3 text-sm"
                        placeholder="Buscar por texto..."
                        value={filters.text || ''}
                        onChange={(e) => update('text', e.target.value)}
                    />
                    <select className="h-10 rounded-lg border border-slate-300 px-3 text-sm" value={filters.status} onChange={(e) => update('status', e.target.value)}>
                        <option value="">Status</option>
                        <option value="published">Publicados</option>
                        <option value="hidden">Ocultos</option>
                        <option value="flagged">Sinalizados</option>
                        <option value="pending">Pendentes</option>
                    </select>
                    <button className="h-10 px-4 rounded-lg border border-slate-300 text-sm" onClick={onExport}>Exportar CSV</button>
                </div>
            </div>
        </div>
    );
}
