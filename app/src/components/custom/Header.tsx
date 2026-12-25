import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Lock, Unlock, Menu, Settings, User as UserIcon, LogOut, Wifi, WifiOff, LoaderCircle } from 'lucide-react';
import appIcon from '/icon-192x192.png';
import { Button } from '@/components/ui/button';
import { useApp } from '@/contexts/AppContext';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { UnlockDialog } from '@/components/custom/UnlockDialog';

interface HeaderProps {
  onMenuClick: () => void;
  onSettingsClick: () => void;
}

export function Header({ onMenuClick, onSettingsClick }: HeaderProps) {
  const { t } = useTranslation();
  const { user, encryptionState, isLocked, lockApp, unlockApp, i2pStatus, logout } = useApp();
  const [showUnlockDialog, setShowUnlockDialog] = useState(false);
  const [showLogoutDialog, setShowLogoutDialog] = useState(false);

  const handleUnlock = async (passphrase: string): Promise<boolean> => {
    const success = await unlockApp(passphrase);
    if (success) {
      setShowUnlockDialog(false);
    }
    return success;
  };

  const getEncryptionIcon = () => {
    if (encryptionState === 'encrypted') {
      return <Lock className="h-4 w-4 text-teal-400" aria-hidden="true" />;
    }
    return <Unlock className="h-4 w-4 text-yellow-500" aria-hidden="true" />;
  };

  const getEncryptionLabel = () => {
    return encryptionState === 'encrypted' ? t('header.encrypted') : t('header.notEncrypted');
  };

  /**
   * Verbindungsstatus — Form UND Farbe tragen den Zustand, nicht nur die Farbe
   * (Craft-Notiz „Struktur kodiert Information“).
   */
  const getConnectionStatus = () => {
    if (i2pStatus?.samConnected) {
      return (
        <span className="flex h-4 w-4 items-center justify-center" role="status" aria-label={t('header.i2pConnected')}>
          <Wifi className="h-4 w-4 text-teal-400" aria-hidden="true" />
        </span>
      );
    }
    if (i2pStatus?.samAvailable) {
      return (
        <span className="flex h-4 w-4 items-center justify-center" role="status" aria-label={t('header.i2pConnecting')}>
          <LoaderCircle className="h-4 w-4 animate-spin text-yellow-500" aria-hidden="true" />
        </span>
      );
    }
    return (
      <span className="flex h-4 w-4 items-center justify-center" role="status" aria-label={t('header.i2pDisconnected')}>
        <WifiOff className="h-4 w-4 text-red-500" aria-hidden="true" />
      </span>
    );
  };

  const getConnectionLabel = () => {
    if (i2pStatus?.samConnected) return t('header.i2pConnected');
    if (i2pStatus?.samAvailable) return t('header.i2pConnecting');
    return t('header.i2pDisconnected');
  };

  const handleLogout = async () => {
    setShowLogoutDialog(false);
    await logout();
  };

  return (
    <>
      <header className="h-16 border-b border-border bg-card flex items-center justify-between px-4 shrink-0">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            onClick={onMenuClick}
            className="md:hidden"
            aria-label={t('header.openMenu')}
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </Button>
          <div className="flex items-center gap-2">
            <img src={appIcon} alt="SecuChat" className="h-6 w-6" />
            <span className="font-semibold text-lg">SecuChat</span>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-4">
          {/* Connection Status */}
          <div
            className="flex items-center gap-2 text-sm text-muted-foreground"
            aria-label={t('header.connectionStatus', { status: getConnectionLabel() })}
          >
            {getConnectionStatus()}
            <span className="hidden sm:inline">
              {getConnectionLabel()}
            </span>
          </div>

          {/* Encryption Status */}
          <div
            className="flex items-center gap-2 text-sm text-muted-foreground"
            aria-label={t('header.encryptionStatus', { status: getEncryptionLabel() })}
          >
            {getEncryptionIcon()}
            <span className="hidden sm:inline">
              {getEncryptionLabel()}
            </span>
          </div>

          {/* Quick Lock — auf Mobile ebenfalls erreichbar (FAB nur in der Liste) */}
          {user && !isLocked && (
            <Button
              variant="ghost"
              size="icon"
              onClick={lockApp}
              aria-label={t('header.lock')}
            >
              <Lock className="h-5 w-5" aria-hidden="true" />
            </Button>
          )}

          {/* User Menu */}
          {user && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="rounded-full"
                  aria-label={t('header.openUserMenu')}
                >
                  <UserIcon className="h-5 w-5" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem className="font-medium">
                  {user.username}
                </DropdownMenuItem>
                <DropdownMenuItem className="text-xs text-muted-foreground">
                  ID: {user.fingerprint.slice(0, 16)}...
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={onSettingsClick}>
                  <Settings className="h-4 w-4 mr-2" aria-hidden="true" />
                  {t('common.settings')}
                </DropdownMenuItem>
                {/* Lock/Unlock moved to dedicated QuickLockButton in header — no duplicate here */}
                {isLocked && (
                  <DropdownMenuItem onClick={() => setShowUnlockDialog(true)}>
                    <Unlock className="h-4 w-4 mr-2" aria-hidden="true" />
                    {t('header.unlock')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-destructive focus:text-destructive"
                  onClick={() => setShowLogoutDialog(true)}
                >
                  <LogOut className="h-4 w-4 mr-2" aria-hidden="true" />
                  {t('header.logout')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </header>

      {/* Abmelden ist irreversibel und wird deshalb bestätigt (H4/FR-008) */}
      <AlertDialog open={showLogoutDialog} onOpenChange={setShowLogoutDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('header.logoutConfirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('header.logoutConfirmDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleLogout}
              className="bg-destructive text-destructive-foreground hover:brightness-110"
            >
              {t('header.logout')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <UnlockDialog
        isOpen={showUnlockDialog}
        onClose={() => setShowUnlockDialog(false)}
        onUnlock={handleUnlock}
      />
    </>
  );
}