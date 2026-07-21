export function PatientGallery({ photos = [] }) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
      {photos.map((p) => (
        <figure key={p.id} className="rounded-xl border overflow-hidden">
          <img src={p.thumbnail_url || p.file_url} alt={p.caption || 'foto'} className="w-full h-28 object-cover" />
          <figcaption className="p-2 text-xs">{p.type}</figcaption>
        </figure>
      ))}
    </div>
  );
}

