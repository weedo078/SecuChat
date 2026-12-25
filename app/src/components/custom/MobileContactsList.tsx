import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UserPlus, Share2, Search } from 'lucide-react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useApp } from '@/contexts/AppContext';
import type { Contact } from '@/types';

interface MobileContactsListProps {
  onAddContact: () => void;
  onShareContact: () => void;
}

/**
 * Kontakte-Screen der mobilen Navigation (H1/FR-005).
 *
 * Die Bottom-Nav navigiert zu BEREICHEN — „Kontakte" ist ein eigener Bereich
 * mit eigener Kopfzeile (Suche, Kontakt hinzufügen, Kontakt teilen) und nicht
 * länger eine Aktion, die einen Dialog öffnet.
 */
export function MobileContactsList({ onAddContact, onShareContact }: MobileContactsListProps) {
  const { t } = useTranslation();
  const { contacts, createChat, setActiveChat } = useApp();
  const [searchQuery, setSearchQuery] = useState('');

  const getInitials = (name: string) =>
    name
      .split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);

  const filteredContacts = contacts.filter((contact) =>
    contact.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const handleOpenChat = async (contact: Contact) => {
    const chat = await createChat(contact);
    setActiveChat(chat);
  };

  return (
    <div className="flex h-full flex-col bg-card">
      {/* Kopfzeile des Bereichs — Aktionen liegen hier, nicht in der Tab-Leiste */}
      <div className="shrink-0 border-b border-border p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{t('contacts.title')}</h2>
          <div className="flex gap-1">
            <Button variant="ghost" size="icon" onClick={onShareContact} aria-label={t('sidebar.shareContact')}>
              <Share2 className="h-5 w-5" aria-hidden="true" />
            </Button>
            <Button variant="ghost" size="icon" onClick={onAddContact} aria-label={t('sidebar.addContact')}>
              <UserPlus className="h-5 w-5" aria-hidden="true" />
            </Button>
          </div>
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            placeholder={t('contacts.searchContacts')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-9"
            aria-label={t('contacts.searchContacts')}
          />
        </div>
      </div>

      {/* Kontaktliste */}
      <div className="flex-1 overflow-y-auto">
        {filteredContacts.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-8 py-12 text-center text-muted-foreground">
            <p className="mb-2 font-medium text-foreground">{t('contacts.noContacts')}</p>
            <p className="mb-6 text-sm">{t('sidebar.addContactsToStart')}</p>
            <Button onClick={onAddContact}>
              <UserPlus className="mr-2 h-4 w-4" aria-hidden="true" />
              {t('sidebar.addContact')}
            </Button>
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {filteredContacts.map((contact) => (
              <li key={contact.id}>
                <button
                  onClick={() => void handleOpenChat(contact)}
                  className="flex w-full items-center gap-3 p-4 text-left transition-colors hover:bg-accent"
                  aria-label={t('sidebar.startChatWith', { name: contact.name })}
                >
                  <div className="relative shrink-0">
                    <Avatar className="h-12 w-12">
                      <AvatarFallback>{getInitials(contact.name)}</AvatarFallback>
                    </Avatar>
                    {contact.status === 'online' && (
                      <span
                        className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-card bg-teal-400"
                        aria-label={t('common.online')}
                        role="status"
                      />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{contact.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {contact.fingerprint.slice(0, 16)}...
                    </p>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}