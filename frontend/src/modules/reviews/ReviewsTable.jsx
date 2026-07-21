import { useState } from 'react';
import { ReviewActions } from './ReviewActions';

export function ReviewsTable({ rows = [], loading = false, onSelect, onBulkAction, onAction, pagination, onLoadMore }) {
    const [selected, setSelected] = useState(new Set());

    const toggleSelected = (id) => {
        const next = new Set(selected);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setSelected(next);
    };

    const selectAll = () => {
        if (selected.size === rows.length) {
            setSelected(new Set());
            return;
        }
        setSelected(new Set(rows.map((r) => r.id)));
    };

    return (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-3 border-b border-slate-200 flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-2 text-sm text-slate-600">
                    <input type="checkbox" checked={selected.size === rows.length && rows.length > 0} onChange={selectAll} /> Selecionar todos
                </label>
                <ReviewActions selected={selected} onAction={(action) => onBulkAction?.(action, Array.from(selected))} />
            </div>
            <div className="overflow-x-auto">
                <table className="w-full min-w-[980px]">
                    <thead className="bg-slate-50 border-b border-slate-200">
                        <tr>
                            <th className="px-4 py-3 text-left text-xs font-semibold text-slate-600 uppercase">Sel</th>
                            <th className="px-4 py-3 text-left text-xs font-semibold text-slate-600 uppercase">Estrelas</th>
                            <th className="px-4 py-3 text-left text-xs font-semibold text-slate-600 uppercase">Paciente</th>
                            <th className="px-4 py-3 text-left text-xs font-semibold text-slate-600 uppercase">Tipo</th>
                            <th className="px-4 py-3 text-left text-xs font-semibold text-slate-600 uppercase">Destinatário</th>
                            <th className="px-4 py-3 text-left text-xs font-semibold text-slate-600 uppercase">Data</th>
                            <th className="px-4 py-3 text-left text-xs font-semibold text-slate-600 uppercase">Comentário</th>
                            <th className="px-4 py-3 text-left text-xs font-semibold text-slate-600 uppercase">Status</th>
                            <th className="px-4 py-3 text-center text-xs font-semibold text-slate-600 uppercase">Ações</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                        {loading ? (
                            <tr><td colSpan="9" className="px-6 py-8 text-center text-slate-500">Carregando...</td></tr>
                        ) : rows.length ? rows.map((row) => (
                            <tr key={row.id}>
                                <td className="px-4 py-3">
                                    <input type="checkbox" checked={selected.has(row.id)} onChange={() => toggleSelected(row.id)} />
                                </td>
                                <td className="px-4 py-3 text-amber-600">{'★'.repeat(row.rating || 0)}{'☆'.repeat(5 - (row.rating || 0))}</td>
                                <td className="px-4 py-3">{row.author_name || 'Anônimo'}</td>
                                <td className="px-4 py-3 capitalize">{row.target_type || '-'}</td>
                                <td className="px-4 py-3">{row.target_id || '-'}</td>
                                <td className="px-4 py-3">{row.created_at ? new Date(row.created_at).toLocaleDateString('pt-BR') : '-'}</td>
                                <td className="px-4 py-3 text-slate-600">{row.comment_preview || ''}</td>
                                <td className="px-4 py-3 text-xs">{row.status || '-'}</td>
                                <td className="px-4 py-3 text-center space-x-2">
                                    <button className="text-sky-600 text-xs" onClick={() => onSelect?.(row)}>Ver</button>
                                    <button className="text-emerald-600 text-xs" onClick={() => onAction?.(row.id, 'publish')}>Publicar</button>
                                    <button className="text-slate-600 text-xs" onClick={() => onAction?.(row.id, 'hide')}>Ocultar</button>
                                </td>
                            </tr>
                        )) : (
                            <tr><td colSpan="9" className="px-6 py-8 text-center text-slate-500">Nenhuma avaliação.</td></tr>
                        )}
                    </tbody>
                </table>
            </div>
            <div className="p-3 border-t border-slate-200 flex items-center justify-between">
                <p className="text-xs text-slate-500">Total: {pagination?.total || rows.length}</p>
                <button className="text-xs text-sky-600" onClick={onLoadMore}>Carregar mais</button>
            </div>
        </div>
    );
}
