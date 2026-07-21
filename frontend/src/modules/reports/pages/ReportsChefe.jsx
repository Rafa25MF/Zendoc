export function ReportsChefe({ data }) {
  return <pre className="rounded-xl border p-4 overflow-auto text-xs">{JSON.stringify(data, null, 2)}</pre>;
}

