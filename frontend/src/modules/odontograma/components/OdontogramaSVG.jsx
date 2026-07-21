export function OdontogramaSVG({ map = {}, onToothClick }) {
  const upper = [18,17,16,15,14,13,12,11,21,22,23,24,25,26,27,28];
  const lower = [48,47,46,45,44,43,42,41,31,32,33,34,35,36,37,38];

  const toothFill = (tooth) => {
    const item = map?.[String(tooth)] || {};
    const procedure = String(item.procedure || '').toLowerCase();
    if (procedure === 'carie') return '#fca5a5';
    if (procedure === 'restauracao') return '#93c5fd';
    if (procedure === 'canal') return '#fcd34d';
    if (procedure === 'extracao') return '#d1d5db';
    if (procedure === 'implante') return '#6ee7b7';
    return '#e5e7eb';
  };

  const renderRow = (items, y) => items.map((tooth, idx) => (
    <g key={tooth} onClick={() => onToothClick?.(tooth)} data-tooth={tooth} style={{ cursor: 'pointer' }}>
      <rect x={idx * 36 + 10} y={y} width="30" height="30" rx="8" fill={toothFill(tooth)} />
      <text x={idx * 36 + 25} y={y + 20} textAnchor="middle" fontSize="10" fill="#111827">{tooth}</text>
    </g>
  ));

  return (
    <svg viewBox="0 0 620 140" className="w-full rounded-xl border border-slate-200 bg-white p-2">
      {renderRow(upper, 20)}
      {renderRow(lower, 80)}
    </svg>
  );
}

