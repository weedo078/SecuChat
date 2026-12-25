import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { useApp } from '@/contexts/AppContext';
import { Header } from '@/components/custom/Header';
import { Sidebar } from '@/components/custom/Sidebar';
import { ChatView } from '@/components/custom/ChatView';
import { ContactManager } from '@/components/custom/ContactManager';
import { AddContactDialog } from '@/components/custom/AddContactDialog';
import { Settings } from '@/components/custom/Settings';
import { Onboarding } from '@/components/custom/Onboarding';
import { FullScreenLock } from '@/components/custom/FullScreenLock';
import { QuickLockButton } from '@/components/custom/QuickLockButton';
import { UpdateNotification } from '@/components/custom/UpdateNotification';
import { MobileNav, type MobileTab } from '@/components/custom/MobileNav';
import { MobileChatList } from '@/components/custom/MobileChatList';
import { MobileContactsList } from '@/components/custom/MobileContactsList';
import { ConfirmDeleteChatDialog } from '@/components/custom/ConfirmDeleteChatDialog';
import { Toaster } from '@/components/ui/sonner';

function App() {
  const { t } = useTranslation();
  const {
    user,
    initialize,
    isLoading,
    isLocked,
    lockApp,
    unlockApp,
    activeChat,
    setActiveChat,
    chats,
  } = useApp();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showContactManager, setShowContactManager] = useState(false);
  const [showShareContact, setShowShareContact] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  // Aktiver Bereich der mobilen Navigation (H1/FR-005)
  const [mobileTab, setMobileTab] = useState<MobileTab>('chats');
  // Gemeinsamer Lösch-Dialog für Mobile und Desktop (H3/FR-007)
  const [chatToDelete, setChatToDelete] = useState<string | null>(null);
  // Bug 1 fix: kein unlockDismissed-Flag mehr. Der State wurde vergessen
  // zurückzusetzen, sodass nach Auto-Lock der Unlock-Dialog nicht mehr öffnete.
  // FullScreenLock mounted direkt aus isLocked.
  const showFullScreenLock = isLocked;

  useEffect(() => {
    initialize();
  }, [initialize]);

  // Basic environment integrity check
  useEffect(() => {
    // Verify we're running in a secure context
    if (!window.isSecureContext && window.location.protocol !== 'file:') {
      console.warn('[App] Not running in a secure context — some features may be limited');
    }

    // Verify Capacitor plugins are intact (if native platform)
    if (typeof window !== 'undefined') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cap = (window as any).Capacitor;
      if (cap?.isNativePlatform?.() && !cap.Plugins) {
        console.error('[App] Capacitor plugins not loaded — possible integrity issue');
      }
    }
  }, []);

  const handleUnlock = async (passphrase: string): Promise<boolean> => {
    return await unlockApp(passphrase);
  };
  // Kein handleCloseUnlockDialog mehr nötig — FullScreenLock hat keinen Close-Button.

  /**
   * Befehle aus der Electron-App-Menüleiste (H6/FR-010).
   *
   * Das Menü sendet nur Befehlsnamen — die Logik bleibt hier im Renderer.
   */
  const handleMenuCommand = useCallback(
    (command: string) => {
      switch (command) {
        case 'add-contact':
          setShowContactManager(true);
          break;
        case 'share-contact':
          setShowShareContact(true);
          break;
        case 'open-chats':
          setActiveChat(null);
          setMobileTab('chats');
          break;
        case 'lock-app':
          lockApp();
          break;
        case 'open-settings':
          setShowSettings(true);
          break;
        case 'focus-search':
          window.dispatchEvent(new Event('secuchat:focus-search'));
          break;
        case 'new-chat':
          window.dispatchEvent(new Event('secuchat:new-chat'));
          break;
        default:
          console.warn('[App] Unbekannter Menübefehl:', command);
      }
    },
    [lockApp, setActiveChat]
  );

  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.onMenuCommand) return;
    return api.onMenuCommand(handleMenuCommand);
  }, [handleMenuCommand]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <div className="h-8 w-8 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="text-muted-foreground">{t('common.loading')}</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <Onboarding onComplete={() => window.location.reload()} />
        <Toaster />
      </>
    );
  }

  const totalUnread = chats.reduce((sum, chat) => sum + (chat.unreadCount || 0), 0);

  return (
    <div className="fixed inset-0 bg-background flex flex-col">
      {/* Fixed Header — da in main.tsx StatusBar.setOverlaysWebView(false) gesetzt
          ist, beginnt das Layout bereits unterhalb der System-Statusbar; ein
          expliziter paddingTop-Workaround entfällt. */}
      <div className="fixed top-0 left-0 right-0 z-50">
        <Header
          onMenuClick={() => setSidebarOpen(true)}
          onSettingsClick={() => setShowSettings(true)}
        />
      </div>

      {/* Main content with padding for fixed header */}
      <div className="flex-1 flex overflow-hidden" style={{ paddingTop: '4rem' }}>
        {/* Desktop Sidebar — ab md dauerhaft sichtbar (FR-004). Damit ist der
            Bereich 768–1023 px nicht mehr leer. */}
        <div className="hidden md:flex w-80 shrink-0 flex-col h-full overflow-hidden">
          <Sidebar
            onAddContact={() => setShowContactManager(true)}
            onShareContact={() => setShowShareContact(true)}
            onDeleteChat={setChatToDelete}
          />
        </div>

        {/* Mobile Sidebar (Sheet) — nur unter md erreichbar. */}
        <Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
          <SheetContent side="left" className="p-0 w-80 [&>button]:hidden" style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}>
            <Sidebar
              onClose={() => setSidebarOpen(false)}
              onAddContact={() => {
                setSidebarOpen(false);
                setShowContactManager(true);
              }}
              onShareContact={() => {
                setSidebarOpen(false);
                setShowShareContact(true);
              }}
              onDeleteChat={setChatToDelete}
            />
          </SheetContent>
        </Sheet>

        {/* Main Content */}
        <div className="flex-1 flex flex-col h-full overflow-hidden">
          {/* Mobile-Bereich — nur unter md und nur ohne aktiven Chat. */}
          {!activeChat && (
            <div className="md:hidden flex-1 flex flex-col overflow-hidden">
              {mobileTab === 'chats' ? (
                <MobileChatList
                  onChatSelect={(chat) => {
                    void setActiveChat(chat);
                  }}
                  onDeleteChat={setChatToDelete}
                />
              ) : (
                <MobileContactsList
                  onAddContact={() => setShowContactManager(true)}
                  onShareContact={() => setShowShareContact(true)}
                />
              )}
            </div>
          )}
          {/* ChatView — Desktop (ab md) immer, Mobile nur bei aktivem Chat. */}
          <div className={activeChat ? 'flex-1 flex flex-col h-full overflow-hidden' : 'hidden md:flex flex-1 flex flex-col h-full overflow-hidden'}>
            <ChatView />
          </div>
        </div>
      </div>

      {/* MobileBottom-Nav — nur auf Mobile und nur ohne aktiven Chat, damit das
          Message-Input des offenen Chats nicht überlagert wird. */}
      {!activeChat && (
        <MobileNav
          activeTab={mobileTab}
          onTabChange={setMobileTab}
          unreadCount={totalUnread}
        />
      )}

      {/* Dialogs */}
      <ContactManager
        isOpen={showContactManager}
        onClose={() => setShowContactManager(false)}
      />
      <AddContactDialog
        isOpen={showShareContact}
        onClose={() => setShowShareContact(false)}
        initialTab="share"
      />
      <Settings
        isOpen={showSettings}
        onClose={() => setShowSettings(false)}
      />

      {/* Gemeinsamer Lösch-Bestätigungsdialog (H3/FR-007) */}
      <ConfirmDeleteChatDialog chatId={chatToDelete} onDismiss={() => setChatToDelete(null)} />

      {showFullScreenLock && (
        <FullScreenLock onUnlock={handleUnlock} />
      )}

      {/* Quick-Lock FAB — mobil, ohne aktiven Chat und oberhalb der Bottom-Nav
          (H5/FR-006), damit die Navigation bedienbar bleibt. */}
      {user && !isLocked && !activeChat && (
        <div className="md:hidden">
          <QuickLockButton variant="fab" onLock={lockApp} />
        </div>
      )}

      <Toaster />

      {/* Auto-update notifications */}
      <UpdateNotification />
    </div>
  );
}

export default App;