export function EmployeeStarsBadge({ avg = 0, count = 0, visible = false }) {
  if (!visible) return null;
  return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 text-xs font-semibold">? {Number(avg).toFixed(1)} ({count})</span>;
}

