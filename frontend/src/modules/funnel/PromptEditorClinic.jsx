import React from 'react';

export default function PromptEditorClinic({
    value,
    useUniversal,
    onToggleUniversal,
    onChange,
    onSave,
    onPreview,
    loading = false
}) {
    return (
        <section className="funnel-card">
            <header className="funnel-card__header">
                <h3>Prompt da Clinica</h3>
                <p>Personalize o tom do funil para a sua unidade.</p>
            </header>
            <label className="funnel-switch">
                <input
                    type="checkbox"
                    checked={useUniversal}
                    onChange={(e) => onToggleUniversal?.(e.target.checked)}
                />
                Usar prompt universal como base
            </label>
            <textarea
                className="funnel-textarea"
                value={value}
                onChange={(e) => onChange?.(e.target.value)}
                maxLength={3000}
                placeholder="Escreva o prompt da clinica"
            />
            <div className="funnel-actions">
                <button type="button" onClick={onPreview} disabled={loading} className="btn-outline">
                    Simular
                </button>
                <button type="button" onClick={onSave} disabled={loading} className="btn-primary">
                    Salvar
                </button>
            </div>
        </section>
    );
}
