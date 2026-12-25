import { useTranslation } from 'react-i18next';
import { Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface QuickLockButtonProps {
  onLock: () => void;
  variant: 'fab' | 'icon';
}

/**
 * Adaptive Quick-Lock-Button.
 *
 * - variant='fab': Mobile FAB, 56x56px, oberhalb der Bottom-Nav (H5/FR-006)
 * - variant='icon': Desktop Header-Icon-Button
 *
 * Visuell identische Lock-Icon, ruft onLock-Callback auf.
 * Sichtbarkeit (nur wenn !isLocked) wird vom Parent gesteuert.
 */
export function QuickLockButton({ onLock, variant }: QuickLockButtonProps) {
  const { t } = useTranslation();

  if (variant === 'fab') {
    return (
      <Button
        onClick={onLock}
        size="icon-fab"
        className="fixed bottom-20 right-4 z-40 rounded-full shadow-lg"
        aria-label={t('lock.quickLock')}
      >
        <Lock className="h-6 w-6" aria-hidden="true" />
      </Button>
    );
  }

  return (
    <Button
      onClick={onLock}
      variant="ghost"
      size="icon"
      aria-label={t('lock.quickLock')}
    >
      <Lock className="h-5 w-5" aria-hidden="true" />
    </Button>
  );
}