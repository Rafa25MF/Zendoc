import { useState } from 'react';
import { useStock } from './hooks/useStock';
import { StockTable } from './StockTable';
import { StockItemForm } from './StockItemForm';
import { StockAdjustModal } from './StockAdjustModal';
import { Suppliers } from './Suppliers';
import { PurchaseOrders } from './PurchaseOrders';
import { StockTransfers } from './StockTransfers';

export function StockPage() {
    const {
        products,
        locations,
        suppliers,
        purchaseOrders,
        loading,
        error,
        createProduct,
        createSupplier,
        adjustStock,
        transferStock,
        createPurchaseOrder
    } = useStock();
    const [adjustOpen, setAdjustOpen] = useState(false);
    const [selectedProduct, setSelectedProduct] = useState(null);

    const handleAdjust = (product) => {
        setSelectedProduct(product);
        setAdjustOpen(true);
    };

    return (
        <div className="space-y-6">
            <header className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                <div>
                    <h2 className="text-2xl font-bold text-slate-800">Estoque</h2>
                    <p className="text-sm text-slate-500">Controle de produtos, lotes, compras e ajustes manuais.</p>
                </div>
                {loading && <span className="text-xs text-slate-400">Carregando...</span>}
            </header>

            {error && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
                    {error}
                </div>
            )}

            <section className="bg-white rounded-xl border border-slate-200 p-4 space-y-4">
                <h3 className="text-sm font-semibold text-slate-700">Novo produto</h3>
                <StockItemForm onSubmit={createProduct} />
            </section>

            <section className="bg-white rounded-xl border border-slate-200 p-4 space-y-4">
                <h3 className="text-sm font-semibold text-slate-700">Produtos cadastrados</h3>
                <StockTable items={products} onAdjust={handleAdjust} />
            </section>

            <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                <section className="bg-white rounded-xl border border-slate-200 p-4">
                    <Suppliers suppliers={suppliers} onCreate={createSupplier} />
                </section>
                <section className="bg-white rounded-xl border border-slate-200 p-4 xl:col-span-2">
                    <PurchaseOrders orders={purchaseOrders} products={products} onCreate={createPurchaseOrder} />
                </section>
            </div>

            <section className="bg-white rounded-xl border border-slate-200 p-4">
                <StockTransfers products={products} locations={locations} onTransfer={transferStock} />
            </section>

            <StockAdjustModal
                open={adjustOpen}
                onClose={() => setAdjustOpen(false)}
                onSubmit={adjustStock}
                product={selectedProduct}
                locations={locations}
            />
        </div>
    );
}
