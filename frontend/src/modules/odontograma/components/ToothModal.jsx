import { useState } from 'react';

export function ToothModal({ open, tooth, quickProcedures = [], onClose, onSave }) {
  const [procedure, setProcedure] = useState('restauracao');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  if (!open) return null;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
      <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-400 font-semibold">Cadastro clínico</p>
            <h3 className="text-lg font-semibold text-slate-800 mt-1">Procedimento do dente {tooth}</h3>
            <p className="text-sm text-slate-500 mt-1">Registre a prótese ou procedimento aplicado neste dente.</p>
          </div>
          <button type="button" className="h-9 w-9 rounded-full border border-slate-200 text-slate-500 hover:text-slate-700 hover:bg-slate-50 text-lg" onClick={onClose} aria-label="Fechar">
            ×
          </button>
        </div>

        <div className="space-y-3">
          <label className="text-xs font-semibold text-slate-500">Atalhos rápidos</label>
          <div className="flex flex-wrap gap-2">
            {quickProcedures.map((item) => (
              <button
                key={item}
                type="button"
                className={`px-3 py-1.5 rounded-full border text-xs font-semibold transition ${procedure === item ? 'bg-sky-600 text-white border-sky-600' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                onClick={() => setProcedure(item)}
              >
                {item}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-500 mb-1">Procedimento / Próteses</label>
            <input
              className="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm"
              value={procedure}
              onChange={(e) => setProcedure(e.target.value)}
              placeholder="Ex.: prótese total, coroa, restauração"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">Data</label>
            <input
              type="date"
              className="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-500 mb-1">Observações</label>
          <textarea
            className="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm"
            rows={4}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Notas clínicas, materiais, recomendações..."
          />
        </div>

        <div className="flex gap-2 justify-end pt-2">
          <button type="button" className="px-4 py-2 border border-slate-200 rounded-lg text-slate-600 hover:bg-slate-50" onClick={onClose}>Cancelar</button>
          <button type="button" className="px-4 py-2 bg-sky-600 text-white rounded-lg hover:bg-sky-700" onClick={() => onSave?.({ tooth_number: tooth, procedure, date, notes })}>Salvar</button>
        </div>
      </div>
    </div>
  );
}

