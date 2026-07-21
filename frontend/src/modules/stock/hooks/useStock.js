import { useCallback, useEffect, useState } from 'react';

const API_BASE = '/api/stock';

async function fetchJson(url, options = {}) {
    const response = await fetch(url, {
        headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
        ...options
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const message = data.error || 'Erro ao carregar dados';
        throw new Error(message);
    }
    return data;
}

export function useStock() {
    const [products, setProducts] = useState([]);
    const [locations, setLocations] = useState([]);
    const [suppliers, setSuppliers] = useState([]);
    const [purchaseOrders, setPurchaseOrders] = useState([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const loadProducts = useCallback(async (params = {}) => {
        setLoading(true);
        setError('');
        try {
            const searchParams = new URLSearchParams(params).toString();
            const data = await fetchJson(`${API_BASE}/products${searchParams ? `${searchParams}` : ''}`);
            setProducts(data.data || []);
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    }, []);

    const loadLocations = useCallback(async () => {
        try {
            const data = await fetchJson(`${API_BASE}/locations`);
            setLocations(data || []);
        } catch (err) {
            setError(err.message);
        }
    }, []);

    const loadSuppliers = useCallback(async () => {
        try {
            const data = await fetchJson(`${API_BASE}/suppliers`);
            setSuppliers(data || []);
        } catch (err) {
            setError(err.message);
        }
    }, []);

    const loadPurchaseOrders = useCallback(async () => {
        try {
            const data = await fetchJson(`${API_BASE}/purchase-orders`);
            setPurchaseOrders(data || []);
        } catch (err) {
            setError(err.message);
        }
    }, []);

    const createProduct = useCallback(async (payload) => {
        const data = await fetchJson(`${API_BASE}/products`, {
            method: 'POST',
            body: JSON.stringify(payload)
        });
        await loadProducts();
        return data;
    }, [loadProducts]);

    const createSupplier = useCallback(async (payload) => {
        const data = await fetchJson(`${API_BASE}/suppliers`, {
            method: 'POST',
            body: JSON.stringify(payload)
        });
        await loadSuppliers();
        return data;
    }, [loadSuppliers]);

    const adjustStock = useCallback(async (payload) => {
        const data = await fetchJson(`${API_BASE}/movements`, {
            method: 'POST',
            body: JSON.stringify(payload)
        });
        await loadProducts();
        return data;
    }, [loadProducts]);

    const transferStock = useCallback(async (payload) => {
        const data = await fetchJson(`${API_BASE}/transfer`, {
            method: 'POST',
            body: JSON.stringify(payload)
        });
        await loadProducts();
        return data;
    }, [loadProducts]);

    const createPurchaseOrder = useCallback(async (payload) => {
        const data = await fetchJson(`${API_BASE}/purchase-orders`, {
            method: 'POST',
            body: JSON.stringify(payload)
        });
        await loadPurchaseOrders();
        return data;
    }, [loadPurchaseOrders]);

    useEffect(() => {
        loadProducts();
        loadLocations();
        loadSuppliers();
        loadPurchaseOrders();
    }, [loadProducts, loadLocations, loadSuppliers, loadPurchaseOrders]);

    return {
        products,
        locations,
        suppliers,
        purchaseOrders,
        loading,
        error,
        loadProducts,
        createProduct,
        createSupplier,
        adjustStock,
        transferStock,
        createPurchaseOrder
    };
}
