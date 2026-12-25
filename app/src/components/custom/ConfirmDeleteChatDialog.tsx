import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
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
import { useApp } from '@/contexts/AppContext';

interface ConfirmDeleteChatDialogProps {
  /** Chat-ID, die gelöscht werden soll — `null` schließt den Dialog. */
  chatId: string | null;
  /** Wird aufgerufen, sobald der Dialog geschlossen wurde. */
  onDismiss: () => void;
}

/**
 * Gemeinsamer Lösch-Bestätigungsdialog für Mobile und Desktop (H3/FR-007).
 *
 * Mobile- und Desktop-Chatliste rendern DIESE Komponente — damit gilt für
 * irreversible Aktionen auf beiden Plattformen dieselbe Regel: erst fragen,
 * dann löschen.
 */
export function ConfirmDeleteChatDialog({ chatId, onDismiss }: ConfirmDeleteChatDialogProps) {
  const { t } = useTranslation();
  const { deleteChat } = useApp();

  const handleDelete = async () => {
    if (!chatId) return;
    try {
      await deleteChat(chatId);
      toast.success(t('chat.chatDeleted'));
    } finally {
      onDismiss();
    }
  };

  return (
    <AlertDialog
      open={chatId !== null}
      onOpenChange={(open) => {
        if (!open) onDismiss();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('chat.deleteChatConfirm')}</AlertDialogTitle>
          <AlertDialogDescription>{t('chat.deleteChatDescription')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleDelete}
            className="bg-destructive text-destructive-foreground hover:brightness-110"
          >
            {t('common.delete')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}