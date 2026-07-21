export function ProfessionalsList({ rows = [], onEdit, onDisable }) {
  return (
    <div className="rounded-xl border p-4 overflow-auto">
      <table className="w-full text-sm">
        <thead><tr><th>Nome</th><th>CRO</th><th>Comissao</th><th /></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.name}</td><td>{r.cro}</td><td>{r.commission_percent}%</td>
              <td><button onClick={() => onEdit?.(r)}>Editar</button> <button onClick={() => onDisable?.(r)}>Desativar</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

