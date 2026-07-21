import { useState } from 'react';

export function ReviewSubmitPage({ clinicName = 'Clinica', logoUrl = '', onSubmit }) {
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [authorName, setAuthorName] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState('');
  const [submittedReviewId, setSubmittedReviewId] = useState('');
  const [removalReason, setRemovalReason] = useState('');

  const handleSubmit = async () => {
    setError('');
    if (!rating) {
      setError('Selecione de 1 a 5 estrelas.');
      return;
    }
    if (authorName.trim() && !consent) {
      setError('Para enviar seu nome, o consentimento LGPD e obrigatorio.');
      return;
    }

    const payload = {
      rating,
      comment,
      author_name: authorName.trim(),
      anonymous,
      consent,
      consent_at: new Date().toISOString()
    };

    const response = await onSubmit?.(payload);
    if (response?.review_id) setSubmittedReviewId(response.review_id);
  };

  const handleRemovalRequest = async () => {
    if (!submittedReviewId) return;
    await onSubmit?.({
      _action: 'request_removal',
      review_id: submittedReviewId,
      reason: removalReason
    });
  };

  return (
    <main className="min-h-screen bg-slate-50 p-4">
      <div className="max-w-md mx-auto bg-white rounded-2xl p-5 border border-slate-200 space-y-4">
        <h1 className="text-xl font-bold text-sky-700">Zendoc</h1>
        {logoUrl ? <img src={logoUrl} alt={clinicName} className="h-16 mx-auto" /> : <h2 className="text-center font-semibold">{clinicName}</h2>}
        <div className="flex justify-center gap-2 text-2xl">
          {[1, 2, 3, 4, 5].map((n) => (
            <button type="button" key={n} onClick={() => setRating(n)}>{n <= rating ? '*' : '-'}</button>
          ))}
        </div>
        <textarea className="w-full border rounded-xl p-3" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Conte como foi o atendimento" />
        <input className="w-full border rounded-xl p-3" value={authorName} onChange={(e) => setAuthorName(e.target.value)} placeholder="Nome (opcional)" />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} /> Enviar anonimamente</label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>Concordo que meus dados sejam usados para fins de registro e melhoria do atendimento (LGPD).</span>
        </label>
        {error ? <p className="text-xs text-red-600">{error}</p> : null}
        <button className="w-full h-11 rounded-xl bg-sky-600 text-white" onClick={handleSubmit}>Enviar avaliacao</button>

        {submittedReviewId ? (
          <section className="rounded-xl border border-slate-200 p-3 space-y-2">
            <p className="text-sm font-medium">Solicitar remocao / anonimizacao</p>
            <input className="w-full border rounded-xl p-2" placeholder="Motivo (opcional)" value={removalReason} onChange={(e) => setRemovalReason(e.target.value)} />
            <button className="w-full h-10 rounded-xl border" onClick={handleRemovalRequest}>Solicitar remocao</button>
          </section>
        ) : null}
      </div>
    </main>
  );
}
