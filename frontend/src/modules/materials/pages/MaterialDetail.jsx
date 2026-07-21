export function MaterialDetail({ material, movements = [] }) {
  if (!material) return null;
  return <div className="rounded-xl border p-4">{material.name} ({movements.length} movimentos)</div>;
}

