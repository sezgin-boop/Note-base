import { CloudOff, Download } from 'lucide-react';
import { exportWorkspace } from '../db';
import { useStore } from '../store';
import { useCloud } from '../sync';
import { toast } from '../ui';

/** Save every board and picture on this device to one file. */
export async function downloadBackup() {
  try {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await exportWorkspace());
    a.download = `notebase-yedek-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  } catch (e) {
    toast(`Couldn't back up: ${(e as Error).message}`);
  }
}

/**
 * Says plainly, on phones too, that edits are not reaching the cloud. Without it the other
 * devices just look as if the edits were lost. Being offline is normal and stays quiet.
 */
export function SyncWarning() {
  const { user, error, signedOut } = useCloud();
  const readOnly = useStore((s) => s.readOnly);
  const setPanel = useStore((s) => s.setPanel);
  const failing = signedOut || (!!user && !!error && navigator.onLine);
  if (readOnly || !failing) return null;
  const why = signedOut
    ? 'You are signed out.'
    : /quota|restricted/i.test(error!)
      ? 'The cloud storage is full.'
      : 'The cloud refused the last sync.';
  return (
    <div className="sync-warning" role="alert">
      <CloudOff size={18} />
      <span>
        <b>Not syncing. {why}</b> New changes stay on this device only.
      </span>
      <button onClick={downloadBackup}>
        <Download size={14} /> Back up
      </button>
      <button onClick={() => setPanel('account')}>Details</button>
    </div>
  );
}
