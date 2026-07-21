export function TopbarReviewButton({ onClick }) {
  return (
    <button onClick={onClick} className="h-9 w-9 rounded-full border border-slate-300 bg-white text-slate-600 hover:text-sky-700 hover:border-sky-300 hover:bg-sky-50 transition-colors" title="Avaliacoes">
      <i className="fa-regular fa-star" />
    </button>
  );
}

