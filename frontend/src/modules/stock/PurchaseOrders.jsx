import { useState } from 'react';

export function PurchaseOrders({ orders, products, onCreate }) {
    const [productId, setProductId] = useState('');
    const [qty, setQty] = useState('');

    const handleSubmit = (event) => {
        event.preventDefault();
        if (!productId || !qty) return;
        onCreate?.({ items: [{ product_id: productId, qty: Number(qty) }] });
        setProductId('');
        setQty('');
    };

    return (
        <div className="space-y-3">
            <h4 className="text-sm font-semibold text-slate-700">Pedidos de Compra</h4>
            <form onSubmit={handleSubmit} className="flex gap-2 flex-wrap">
                <select value={productId} onChange={(e) => setProductId(e.target.value)} className="border border-slate-300 rounded-lg px-3 py-2 text-sm">
                    <option value="">Selecione o produto</option>
                    {products.map((product) => (
                        <option key={product.id} value={product.id}>{product.name}</option>
                    ))}
                </select>
                <input value={qty} onChange={(e) => setQty(e.target.value)} placeholder="Qtd" type="number" className="border border-slate-300 rounded-lg px-3 py-2 text-sm w-24" />
                <button type="submit" className="px-3 py-2 rounded-lg bg-emerald-600 text-white text-sm">Criar PO</button>
            </form>
            <ul className="space-y-2 text-sm text-slate-600">
                {orders.map((order) => (
                    <li key={order.id} className="rounded-lg border border-slate-200 px-3 py-2">
                        <div className="flex justify-between">
                            <span>PO {order.id.slice(0, 6)}</span>
                            <span className="text-xs text-slate-400">{order.status}</span>
                        </div>
                    </li>
                ))}
                {orders.length === 0 && <li className="text-slate-400">Nenhum pedido de compra.</li>}
            </ul>
        </div>
    );
}
