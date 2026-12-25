/**
 * Mobile Navigation Component
 *
 * Provides bottom navigation bar for mobile devices.
 * Replaces the desktop sidebar with a touch-friendly bottom nav.
 * Uses CSS env(safe-area-*) for safe area handling.
 *
 * H1/FR-005: Die Leiste trägt ausschliesslich NAVIGATION (Chats, Kontakte).
 * Aktionen wie „Kontakt hinzufügen“ oder „Einstellungen“ liegen in der
 * Kopfzeile des jeweiligen Bereichs bzw. im Benutzermenü.
 */

import { useTranslation } from 'react-i18next';
import { MessageSquare, Users } from 'lucide-react';
import { cn } from '@/lib/utils';

export type MobileTab = 'chats' | 'contacts';

interface MobileNavProps {
  activeTab: MobileTab;
  onTabChange: (tab: MobileTab) => void;
  /** Summe der ungelesenen Nachrichten — Badge mit Zahl (L4). */
  unreadCount: number;
}

export function MobileNav({ activeTab, onTabChange, unreadCount }: MobileNavProps) {
  const { t } = useTranslation();

  return (
    <nav
      className={cn(
        'fixed bottom-0 left-0 right-0 z-50',
        'border-t border-border bg-card/95 backdrop-blur-lg',
        'md:hidden' // Hide on desktop (md and up)
      )}
      style={{
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
      }}
      aria-label={t('mobileNav.navigation')}
    >
      <div className="flex h-16 items-center justify-around">
        {/* Chats Tab */}
        <button
          onClick={() => onTabChange('chats')}
          className={cn(
            'flex h-full min-h-[44px] flex-1 flex-col items-center justify-center',
            'transition-colors duration-200',
            activeTab === 'chats'
              ? 'text-primary'
              : 'text-muted-foreground hover:text-foreground'
          )}
          aria-label={t('mobileNav.chats')}
          aria-current={activeTab === 'chats' ? 'page' : undefined}
        >
          <div className="relative">
            <MessageSquare className="h-6 w-6" aria-hidden="true" />
            {unreadCount > 0 && (
              <span
                className="absolute -right-2 -top-2 min-w-[18px] rounded-full bg-primary px-1 text-center text-[11px] font-semibold leading-[18px] text-primary-foreground"
                aria-label={t('sidebar.unreadMessages', { count: unreadCount })}
              >
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
          </div>
          <span className="mt-1 text-xs">{t('mobileNav.chats')}</span>
        </button>

        {/* Contacts Tab */}
        <button
          onClick={() => onTabChange('contacts')}
          className={cn(
            'flex h-full min-h-[44px] flex-1 flex-col items-center justify-center',
            'transition-colors duration-200',
            activeTab === 'contacts'
              ? 'text-primary'
              : 'text-muted-foreground hover:text-foreground'
          )}
          aria-label={t('mobileNav.contacts')}
          aria-current={activeTab === 'contacts' ? 'page' : undefined}
        >
          <Users className="h-6 w-6" aria-hidden="true" />
          <span className="mt-1 text-xs">{t('mobileNav.contacts')}</span>
        </button>
      </div>
    </nav>
  );
}

/**
 * Mobile Header Component
 *
 * Condensed header for mobile with safe area support.
 */
interface MobileHeaderProps {
  title: string;
  onBack?: () => void;
  rightAction?: React.ReactNode;
}

export function MobileHeader({ title, onBack, rightAction }: MobileHeaderProps) {
  const { t } = useTranslation();

  return (
    <header
      className={cn(
        'sticky top-0 z-40',
        'border-b border-border bg-card/95 backdrop-blur-lg'
      )}
      style={{
        paddingTop: 'env(safe-area-inset-top, 0px)',
      }}
    >
      <div className="flex h-14 items-center justify-between px-4">
        <div className="flex items-center gap-3">
          {onBack && (
            <button
              onClick={onBack}
              className="-ml-2 flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full p-2 hover:bg-accent"
              aria-label={t('common.back')}
            >
              <svg
                className="h-6 w-6"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M15 19l-7-7 7-7"
                />
              </svg>
            </button>
          )}
          <h1 className="truncate text-lg font-semibold">{title}</h1>
        </div>
        {rightAction && <div className="flex items-center">{rightAction}</div>}
      </div>
    </header>
  );
}

/**
 * Safe Area Container
 *
 * Wraps content to handle safe areas on mobile devices.
 */
interface SafeAreaContainerProps {
  children: React.ReactNode;
  className?: string;
  bottomNav?: boolean;
}

export function SafeAreaContainer({
  children,
  className,
  bottomNav = false,
}: SafeAreaContainerProps) {
  // Calculate bottom padding including nav height if present
  const bottomPadding = bottomNav ? 'calc(env(safe-area-inset-bottom, 0px) + 64px)' : 'env(safe-area-inset-bottom, 0px)';

  return (
    <div
      className={cn('min-h-screen', className)}
      style={{
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingBottom: bottomPadding,
        paddingLeft: 'env(safe-area-inset-left, 0px)',
        paddingRight: 'env(safe-area-inset-right, 0px)',
      }}
    >
      {children}
    </div>
  );
}