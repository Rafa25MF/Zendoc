export function ReviewActions({ selected, onAction }) {
    const disabled = !selected || selected.size === 0;
    return (
        <div className="flex gap-2 flex-wrap">
            <button className="px-3 py-1.5 rounded-lg border text-xs" disabled={disabled} onClick={() => onAction?.('publish')}>Publicar</button>
            <button className="px-3 py-1.5 rounded-lg border text-xs" disabled={disabled} onClick={() => onAction?.('hide')}>Ocultar</button>
            <button className="px-3 py-1.5 rounded-lg border text-xs" disabled={disabled} onClick={() => onAction?.('flag')}>Sinalizar</button>
            <button className="px-3 py-1.5 rounded-lg border text-xs" disabled={disabled} onClick={() => onAction?.('delete')}>Excluir</button>
        </div>
    );
}
