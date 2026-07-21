import { useMemo, useState } from 'react';
import { OdontogramaSVG } from '../components/OdontogramaSVG';
import { ToothModal } from '../components/ToothModal';
import { ToothHistoryPanel } from '../components/ToothHistoryPanel';

export function OdontogramaPage({ map = {}, onSave }) {
  const [selectedTooth, setSelectedTooth] = useState(null);
  const [history, setHistory] = useState([]);

  const quickProcedures = useMemo(() => [
    'carie',
    'restauracao',
    'canal',
    'extracao',
    'implante',
    'coroa',
    'protese',
    'limpeza',
    'outro'
  ], []);

  return (
    <div className="space-y-4">
      <OdontogramaSVG map={map} onToothClick={setSelectedTooth} />
      <ToothHistoryPanel entries={history} />
      <ToothModal
        open={!!selectedTooth}
        tooth={selectedTooth}
        quickProcedures={quickProcedures}
        onClose={() => setSelectedTooth(null)}
        onSave={async (payload) => {
          await onSave?.(payload);
          setHistory((prev) => [payload, ...prev]);
          setSelectedTooth(null);
        }}
      />
    </div>
  );
}

