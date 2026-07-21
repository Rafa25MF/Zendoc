export function PatientDocuments({ documents = [] }) {
  return (
    <div className="rounded-xl border p-4 space-y-2">
      {documents.map((d) => (
        <a key={d.id} href={d.file_url} className="block text-sm text-sky-700 underline">{d.name} ({d.doc_type})</a>
      ))}
    </div>
  );
}

