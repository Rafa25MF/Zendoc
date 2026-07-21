import { useState } from 'react';

export function StockAdjustModal({ open, onClose, onSubmit, product, locations }) {
    const [form, setForm] = useState({ qty: '', reason: '', location_id: '' });

    if (!open) return null;

    const handleChange = (event) => {
        const { name, value } = event.target;
        setForm((prev) => ({ ...prev, [name]: value }));
    };

    const handleSubmit = (event) => {
        event.preventDefault();
        onSubmit?.({
            product_id: product?.id,
            qty: Number(form.qty || 0),
            type: Number(form.qty || 0) >= 0 ? 'in' : 'out',
            reason: form.reason,
            location_id: form.location_id || undefined
        });
        setForm({ qty: '', reason: '', location_id: '' });
        onClose?.();
    };

    return (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
            <div className="bg-white rounded-xl w-full max-w-md p-6">
                <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-semibold text-slate-800">Ajuste manual</h3>
                    <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600">?</button>
                </div>
                <form onSubmit={handleSubmit} className="space-y-3">
                    <p className="text-sm text-slate-600">{product?.name}</p>
                    <input name="qty" value={form.qty} onChange={handleChange} placeholder="Quantidade (+/-)" type="number" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" required />
                    <select name="location_id" value={form.location_id} onChange={handleChange} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
                        <option value="">Local padrão</option>
                        {locations.map((loc) => (
                            <option key={loc.id} value={loc.id}>{loc.name}</option>
                        ))}
                    </select>
                    <textarea name="reason" value={form.reason} onChange={handleChange} placeholder="Motivo do ajuste" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" required />
                    <button type="submit" className="w-full bg-emerald-600 text-white rounded-lg py-2 text-sm font-semibold">Salvar ajuste</button>
                </form>
            </div>
        </div>
    );
}
