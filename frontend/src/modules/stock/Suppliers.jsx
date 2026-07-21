import { useState } from 'react';

export function Suppliers({ suppliers, onCreate }) {
    const [name, setName] = useState('');

    const handleSubmit = (event) => {
        event.preventDefault();
        onCreate?.({ name });
        setName('');
    };

    return (
        <div className="space-y-3">
            <h4 className="text-sm font-semibold text-slate-700">Fornecedores</h4>
            <form onSubmit={handleSubmit} className="flex gap-2">
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nome do fornecedor" className="flex-1 border border-slate-300 rounded-lg px-3 py-2 text-sm" required />
                <button type="submit" className="px-3 py-2 rounded-lg bg-sky-600 text-white text-sm">Adicionar</button>
            </form>
            <ul className="space-y-2 text-sm text-slate-600">
                {suppliers.map((supplier) => (
                    <li key={supplier.id} className="rounded-lg border border-slate-200 px-3 py-2">{supplier.name}</li>
                ))}
                {suppliers.length === 0 && <li className="text-slate-400">Nenhum fornecedor cadastrado.</li>}
            </ul>
        </div>
    );
}
