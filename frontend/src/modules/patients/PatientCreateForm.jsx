import { useState } from 'react';

export function PatientCreateForm({ onSubmit }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [consentSensitiveData, setConsentSensitiveData] = useState(false);

  const handleSave = async () => {
    await onSubmit?.({
      name,
      email,
      consent_sensitive_data: consentSensitiveData,
      consent_sensitive_data_at: consentSensitiveData ? new Date().toISOString() : null
    });
  };

  return (
    <div className="space-y-3">
      <input className="w-full rounded border p-2" placeholder="Nome" value={name} onChange={(e) => setName(e.target.value)} />
      <input className="w-full rounded border p-2" placeholder="E-mail" value={email} onChange={(e) => setEmail(e.target.value)} />
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={consentSensitiveData} onChange={(e) => setConsentSensitiveData(e.target.checked)} />
        <span>Concordo com o uso de dados sensiveis para continuidade do atendimento (LGPD).</span>
      </label>
      <button className="rounded border px-3 py-2" onClick={handleSave}>Salvar paciente</button>
    </div>
  );
}
