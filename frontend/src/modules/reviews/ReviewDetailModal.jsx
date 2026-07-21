export function ReviewDetailModal({ review, onClose, onAction }) {
    if (!review) return null;
    return (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-xl max-w-2xl w-full p-5 space-y-4">
                <div className="flex items-center justify-between">
                    <h3 className="text-lg font-semibold text-slate-800">Avaliação {review.id}</h3>
                    <button onClick={onClose} className="text-slate-400 hover:text-slate-600">Fechar</button>
                </div>
                <div className="text-sm text-slate-600">Nota: {review.rating}</div>
                <div className="text-sm text-slate-600">Paciente: {review.author_name || 'Anônimo'}</div>
                <div className="text-sm text-slate-600">Status: {review.status}</div>
                <div className="bg-slate-50 rounded-xl p-3 text-sm text-slate-700">{review.comment || 'Sem comentário'}</div>
                <div className="flex gap-2">
                    <button className="px-3 py-2 rounded-lg bg-emerald-600 text-white text-sm" onClick={() => onAction?.(review.id, 'publish')}>Publicar</button>
                    <button className="px-3 py-2 rounded-lg border text-sm" onClick={() => onAction?.(review.id, 'hide')}>Ocultar</button>
                </div>
            </div>
        </div>
    );
}
