import { useState } from 'react';

export function ChefeReviewModeration({ rows = [], onAction }) {
  const [reasonById, setReasonById] = useState({});
  const [passwordById, setPasswordById] = useState({});

  const perform = async (review, action) => {
    const reason = reasonById[review.id] || '';
    const reauth_password = passwordById[review.id] || '';
    if (['delete', 'anonymize'].includes(action) && !reauth_password) {
      return;
    }
    await onAction?.(review, action, { note: reason, reason, reauth_password });
  };

  return (
    <div className="space-y-3">
      {rows.map((r) => (
        <article key={r.id} className="rounded-xl border p-3">
          <p className="font-semibold">{r.rating}* - {r.target_type}</p>
          <p className="text-sm text-slate-600">{r.comment || 'Sem comentario'}</p>
          <input
            className="mt-2 w-full rounded border p-2 text-sm"
            placeholder="Motivo/nota da moderacao"
            value={reasonById[r.id] || ''}
            onChange={(e) => setReasonById((prev) => ({ ...prev, [r.id]: e.target.value }))}
          />
          <input
            className="mt-2 w-full rounded border p-2 text-sm"
            type="password"
            placeholder="Senha para confirmacao (reauth)"
            value={passwordById[r.id] || ''}
            onChange={(e) => setPasswordById((prev) => ({ ...prev, [r.id]: e.target.value }))}
          />
          <div className="mt-2 flex gap-2 flex-wrap">
            <button onClick={() => perform(r, 'publish')}>Publicar</button>
            <button onClick={() => perform(r, 'hide')}>Ocultar</button>
            <button onClick={() => perform(r, 'delete')}>Excluir</button>
            <button onClick={() => perform(r, 'anonymize')}>Anonimizar</button>
          </div>
        </article>
      ))}
    </div>
  );
}
