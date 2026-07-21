export function SidebarReviewsQRCode({ open, qrDataUrl, onRegenerate, onClose }) {
  if (!open) return null;
  return (
    <aside className="fixed right-0 top-0 h-full w-full sm:max-w-lg bg-white border-l border-slate-200 shadow-2xl z-50">
      <header className="h-16 border-b border-slate-200 px-5 flex items-center justify-between">
        <h3 className="font-semibold text-slate-800">Avaliacoes - QR Code</h3>
        <button onClick={onClose} className="h-8 w-8 rounded-lg text-slate-500 hover:bg-slate-100"><i className="fa-solid fa-xmark" /></button>
      </header>
      <div className="p-5 space-y-4">
        {qrDataUrl ? <img src={qrDataUrl} alt="QR Avaliacoes" className="w-64 h-64 mx-auto" /> : <p className="text-sm text-slate-500">Sem QR ativo</p>}
        <button onClick={onRegenerate} className="w-full h-10 rounded-lg bg-sky-600 text-white">Regenerar QR</button>
      </div>
    </aside>
  );
}

