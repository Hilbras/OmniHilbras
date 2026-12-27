import { CheckCircle2, CircleAlert } from 'lucide-react';
import { badgeTone } from '../../ui/primitives';

export function NoticeBanner({ notice, noticeError }: { notice: string; noticeError: boolean }) {
  if (!notice) return null;
  return (
    <div
      role="status"
      className={`mb-5 flex items-center gap-2 rounded-xl border px-3.5 py-3 text-xs ${noticeError ? badgeTone.bad : 'border-success/25 bg-success/10 text-success'}`}
    >
      {noticeError ? (
        <CircleAlert className="h-4 w-4" aria-hidden="true" />
      ) : (
        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
      )}
      {notice}
    </div>
  );
}
