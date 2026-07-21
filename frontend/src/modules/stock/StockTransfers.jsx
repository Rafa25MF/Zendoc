import { useState } from 'react';

export function StockTransfers({ products, locations, onTransfer }) {
    const [form, setForm] = useState({ product_id: '', from: '', to: '', qty: '' });

    const handleChange = (event) => {
        const { name, value } = event.target;
        setForm((prev) => ({ ...prev, [name]: value }));
    };

    const handleSubmit = (event) => {
        event.preventDefault();
        onTransfer?.({
            product_id: form.product_id,
            location_from: form.from,
            location_to: form.to,
            qty: Number(form.qty || 0)
        });
        setForm({ product_id: '', from: '', to: '', qty: '' });
    };

    return (
        <div className="space-y-3">
            <h4 className="text-sm font-semibold text-slate-700">Transferência</h4>
            <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-4 gap-2">
                <select name="product_id" value={form.product_id} onChange={handleChange} className="border border-slate-300 rounded-lg px-3 py-2 text-sm">
                    <option value="">Produto</option>
                    {products.map((product) => (
                        <option key={product.id} value={product.id}>{product.name}</option>
                    ))}
                </select>
                <select name="from" value={form.from} onChange={handleChange} className="border border-slate-300 rounded-lg px-3 py-2 text-sm">
                    <option value="">Origem</option>
                    {locations.map((loc) => (
                        <option key={loc.id} value={loc.id}>{loc.name}</option>
                    ))}
                </select>
                <select name="to" value={form.to} onChange={handleChange} className="border border-slate-300 rounded-lg px-3 py-2 text-sm">
                    <option value="">Destino</option>
                    {locations.map((loc) => (
                        <option key={loc.id} value={loc.id}>{loc.name}</option>
                    ))}
                </select>
                <input name="qty" value={form.qty} onChange={handleChange} placeholder="Qtd" type="number" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
                <button type="submit" className="md:col-span-4 bg-slate-800 text-white rounded-lg py-2 text-sm">Transferir</button>
            </form>
        </div>
    );
}
