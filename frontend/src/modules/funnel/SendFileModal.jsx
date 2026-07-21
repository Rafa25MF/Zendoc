import React from 'react';

export default function SendFileModal({
    open,
    patient,
    files,
    selectedFileId,
    onSelectFile,
    scheduledAt,
    onScheduledAtChange,
    generateByAi,
    onToggleAi,
    message,
    onMessageChange,
    onGeneratePreview,
    onSubmit,
    onClose,
    lockAiNotice
}) {
    if (!open) return null;
    return (
        <div className="modal-backdrop">
            <div className="modal-card">
                <header className="modal-header">
                    <h3>Enviar arquivo</h3>
                    <button type="button" onClick={onClose} className="btn-ghost">Fechar</button>
                </header>
                <div className="modal-body">
                    <div className="modal-grid">
                        <div>
                            <label>Paciente</label>
                            <p className="modal-value">{patient?.name || '-'}</p>
                            <p className="modal-subvalue">{patient?.phone || ''}</p>
                        </div>
                        <div>
                            <label>Arquivo</label>
                            <select value={selectedFileId || ''} onChange={(e) => onSelectFile?.(e.target.value)}>
                                <option value="">Selecione</option>
                                {(files || []).map((file) => (
                                    <option key={file.id} value={file.id}>{file.originalName}</option>
                                ))}
                            </select>
                            {lockAiNotice ? <p className="modal-warning">{lockAiNotice}</p> : null}
                        </div>
                    </div>
                    <label>Data/Hora</label>
                    <input type="datetime-local" value={scheduledAt || ''} onChange={(e) => onScheduledAtChange?.(e.target.value)} />
                    <label className="modal-switch">
                        <input type="checkbox" checked={generateByAi} onChange={(e) => onToggleAi?.(e.target.checked)} />
                        Gerar mensagem por IA
                    </label>
                    <div className="modal-actions">
                        <button type="button" onClick={onGeneratePreview} className="btn-outline">Gerar mensagem</button>
                    </div>
                    <textarea value={message || ''} onChange={(e) => onMessageChange?.(e.target.value)} placeholder="Mensagem ao paciente" />
                </div>
                <footer className="modal-footer">
                    <button type="button" onClick={onClose} className="btn-outline">Cancelar</button>
                    <button type="button" onClick={onSubmit} className="btn-primary">Agendar envio</button>
                </footer>
            </div>
        </div>
    );
}
