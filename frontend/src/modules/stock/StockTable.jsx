export function StockTable({ items, onAdjust }) {
    return (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="min-w-full text-sm">
                <thead className="bg-slate-50">
                    <tr>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-slate-500 uppercase">SKU</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-slate-500 uppercase">Produto</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-slate-500 uppercase">Categoria</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-slate-500 uppercase">Custo</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-slate-500 uppercase">Preço</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-slate-500 uppercase">Reorder</th>
                        <th className="px-4 py-3 text-center text-xs font-semibold text-slate-500 uppercase">Ações</th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                    {items.length === 0 && (
                        <tr>
                            <td className="px-4 py-4 text-center text-slate-400" colSpan="7">Nenhum produto cadastrado.</td>
                        </tr>
                    )}
                    {items.map((item) => (
                        <tr key={item.id || item._id}>
                            <td className="px-4 py-3 text-slate-600">{item.sku}</td>
                            <td className="px-4 py-3 text-slate-800 font-medium">{item.name}</td>
                            <td className="px-4 py-3 text-slate-500">{item.category || 'geral'}</td>
                            <td className="px-4 py-3 text-slate-500">R$ {Number(item.cost || 0).toFixed(2)}</td>
                            <td className="px-4 py-3 text-slate-500">R$ {Number(item.price || 0).toFixed(2)}</td>
                            <td className="px-4 py-3 text-slate-500">{item.reorder_point || 0}</td>
                            <td className="px-4 py-3 text-center">
                                <button
                                    type="button"
                                    onClick={() => onAdjust?.(item)}
                                    className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                                >
                                    Ajustar
                                </button>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
