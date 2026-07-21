import { useState } from 'react';

export function StockItemForm({ onSubmit }) {
    const [form, setForm] = useState({
        sku: '',
        name: '',
        category: '',
        unit: 'un',
        cost: '',
        price: '',
        reorder_point: ''
    });

    const handleChange = (event) => {
        const { name, value } = event.target;
        setForm((prev) => ({ ...prev, [name]: value }));
    };

    const handleSubmit = (event) => {
        event.preventDefault();
        onSubmit?.({
            ...form,
            cost: Number(form.cost || 0),
            price: Number(form.price || 0),
            reorder_point: Number(form.reorder_point || 0)
        });
        setForm({ sku: '', name: '', category: '', unit: 'un', cost: '', price: '', reorder_point: '' });
    };

    return (
        <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-7 gap-3">
            <input name="sku" value={form.sku} onChange={handleChange} placeholder="SKU" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" required />
            <input name="name" value={form.name} onChange={handleChange} placeholder="Nome do produto" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" required />
            <input name="category" value={form.category} onChange={handleChange} placeholder="Categoria" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input name="unit" value={form.unit} onChange={handleChange} placeholder="Unidade" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input name="cost" value={form.cost} onChange={handleChange} placeholder="Custo" type="number" step="0.01" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input name="price" value={form.price} onChange={handleChange} placeholder="Preço" type="number" step="0.01" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input name="reorder_point" value={form.reorder_point} onChange={handleChange} placeholder="Mínimo" type="number" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <button type="submit" className="md:col-span-7 bg-sky-600 text-white px-4 py-2 rounded-lg text-sm font-semibold hover:bg-sky-700">
                Adicionar produto
            </button>
        </form>
    );
}
