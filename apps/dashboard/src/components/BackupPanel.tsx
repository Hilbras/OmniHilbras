import { useEffect, useState } from 'react';
import { getGatewaySystemInfo } from '../lib/gatewayClient';
import { ExportSection } from './backup/ExportSection';
import { ImportSection } from './backup/ImportSection';
import { ScheduleSection } from './backup/ScheduleSection';

/**
 * The portable backup page: export on the left, import on the right, each with its own passphrase,
 * and the scheduled local backup card underneath.
 *
 * The two flows used to share one passphrase pair and one status line, so a passphrase typed for
 * an export could sit in the import form, and an import failure rendered below the Import button
 * where it was easy to miss. Each action now owns its fields and shows its result next to the
 * button that caused it.
 */
export function BackupPanel() {
  const [workspace, setWorkspace] = useState<{ version: string; dataDir: string | null }>();
  useEffect(() => {
    let active = true;
    void getGatewaySystemInfo()
      .then((info) => {
        if (active) setWorkspace(info);
      })
      .catch(() => {
        // The target line is diagnostic; an older gateway simply does not have it.
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="space-y-4">
      {workspace && (
        <p className="muted font-mono text-[10px]">
          This workspace: {workspace.dataDir ?? 'unknown directory'} · gateway {workspace.version}
        </p>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <ExportSection />
        <ImportSection />
      </div>
      <ScheduleSection />
    </div>
  );
}
