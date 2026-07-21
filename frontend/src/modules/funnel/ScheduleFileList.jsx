import React from 'react';

export default function ScheduleFileList({ rows, onCancel }) {
    return (
        <section className="funnel-card">
            <header className="funnel-card__header">
                <h3>Envios agendados</h3>
                <p>Controle dos envios pendentes e concluídos.</p>
            </header>
            <table className="funnel-table">
                <thead>
                    <tr>
                        <th>Arquivo</th>
                        <th>Agendado</th>
                        <th>Status</th>
                        <th></th>
                    </tr>
                </thead>
                <tbody>
                    {(rows || []).length ? (rows || []).map((row) => (
                        <tr key={row.id}>
                            <td>{row.file_name || row.file_id}</td>
                            <td>{row.scheduled_at || '-'}</td>
                            <td>{row.status || 'pending'}</td>
                            <td>
                                {row.status === 'pending' ? (
                                    <button type="button" onClick={() => onCancel?.(row.id)} className="btn-outline">
                                        Cancelar
                                    </button>
                                ) : (
                                    <span className="funnel-muted">-</span>
                                )}
                            </td>
                        </tr>
                    )) : (
                        <tr>
                            <td colSpan="4">Nenhum envio agendado.</td>
                        </tr>
                    )}
                </tbody>
            </table>
        </section>
    );
}
