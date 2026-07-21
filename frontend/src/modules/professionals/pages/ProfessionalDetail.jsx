export function ProfessionalDetail({ professional }) {
  if (!professional) return null;
  return <div className="rounded-xl border p-4">{professional.name} - {professional.email}</div>;
}

