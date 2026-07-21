import React from 'react';

export default function PromptEditorUniversal({
    value,
    onChange,
    onSave,
    onPreview,
    loading = false
}) {
    return (
        <section className="funnel-card">
            <header className="funnel-card__header">
                <h3>Prompt Universal</h3>
                <p>Define diretrizes globais para as respostas da IA.</p>
            </header>
            <textarea
                className="funnel-textarea"
                value={value}
                onChange={(e) => onChange?.(e.target.value)}
                maxLength={3000}
                placeholder="Escreva o prompt universal aqui"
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
