import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MessageSquare, Plus, Search, Share2, UserPlus, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { useApp } from '@/contexts/AppContext';
import type { Chat, Contact } from '@/types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

interface SidebarProps {
  onAddContact: () => void;
  onShareContact: () => void;
  /** Wird nur auf Mobile gesetzt — blendet einen expliziten Schließen-Button ein. */
  onClose?: () => void;
  /** Fordert die Löschung an — die Bestätigung übernimmt der gemeinsame Dialog. */
  onDeleteChat?: (chatId: string) => void;
}

export function Sidebar({ onAddContact, onShareContact, onClose, onDeleteChat }: SidebarProps) {
  const { t } = useTranslation();
  const { chats, activeChat, setActiveChat, contacts, createChat, user, chatPreviews } = useApp();
  const [searchQuery, setSearchQuery] = useState('');
  const [showNewChatDialog, setShowNewChatDialog] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const filteredChats = chats.filter(chat =>
    chat.contact?.name?.toLowerCase().includes(searchQuery.toLowerCase())
  );

  // Befehle aus der Electron-Menüleiste (H6/FR-010): Strg+F fokussiert die
  // Suche, Strg+N öffnet den Dialog für einen neuen Chat.
  useEffect(() => {
    const focusSearch = () => searchInputRef.current?.focus();
    const newChat = () => setShowNewChatDialog(true);
    window.addEventListener('secuchat:focus-search', focusSearch);
    window.addEventListener('secuchat:new-chat', newChat);
    return () => {
      window.removeEventListener('secuchat:focus-search', focusSearch);
      window.removeEventListener('secuchat:new-chat', newChat);
    };
  }, []);

  const handleChatClick = (chat: Chat) => {
    setActiveChat(chat);
  };

  const handleNewChat = async (contact: Contact) => {
    const chat = await createChat(contact);
    setActiveChat(chat);
    setShowNewChatDialog(false);
  };

  const formatTime = (timestamp?: string) => {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    const now = new Date();

    if (date.toDateString() === now.toDateString()) {
      return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    }

    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) {
      return t('sidebar.yesterday');
    }

    return date.toLocaleDateString(undefined, { day: '2-digit', month: '2-digit' });
  };

  const getInitials = (name: string) => {
    return name
      .split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
  };

  return (
    <div className="w-full h-full flex flex-col bg-card border-r border-border overflow-hidden">
      {/* Header */}
      <div className="p-4 border-b border-border shrink-0">
        {/* Account in der Kopfleiste (M4) — kritische Aktionen gehören nicht
            an den unteren Rand der Sidebar. */}
        {user && (
          <div className="mb-3 flex items-center gap-3 rounded-lg border border-border p-2">
            <Avatar className="h-9 w-9" aria-label={t('sidebar.myAvatar', { name: user.username })}>
              <AvatarFallback>{getInitials(user.username)}</AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{user.username}</p>
              <p className="truncate text-xs text-muted-foreground">
                {user.fingerprint.slice(0, 20)}...
              </p>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between mb-4">
          <h2 className="font-semibold text-lg">{t('sidebar.chats')}</h2>
          <div className="flex gap-1">
            <Dialog open={showNewChatDialog} onOpenChange={setShowNewChatDialog}>
              <DialogTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('sidebar.createNewChat')}
                  className="hover:bg-accent"
                >
                  <Plus className="h-5 w-5" aria-hidden="true" />
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>{t('sidebar.newChat')}</DialogTitle>
                  <DialogDescription>
                    {t('sidebar.newChatDescription')}
                  </DialogDescription>
                </DialogHeader>
                <ScrollArea className="max-h-[300px] mt-4">
                  <div className="space-y-2">
                    {contacts.filter(c => !chats.find(ch => ch.contactId === c.id)).map(contact => (
                      <button
                        key={contact.id}
                        onClick={() => handleNewChat(contact)}
                        className="w-full flex items-center gap-3 p-3 rounded-lg hover:bg-accent transition-colors text-left"
                        aria-label={t('sidebar.startChatWith', { name: contact.name })}
                      >
                        <Avatar className="h-10 w-10">
                          <AvatarFallback>{getInitials(contact.name)}</AvatarFallback>
                        </Avatar>
                        <div>
                          <p className="font-medium">{contact.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {contact.fingerprint.slice(0, 16)}...
                          </p>
                        </div>
                      </button>
                    ))}
                    {contacts.filter(c => !chats.find(ch => ch.contactId === c.id)).length === 0 && (
                      <p className="text-center text-muted-foreground py-4">
                        {t('sidebar.noMoreContacts')}
                      </p>
                    )}
                  </div>
                </ScrollArea>
              </DialogContent>
            </Dialog>
            <Button
              variant="ghost"
              size="icon"
              onClick={onAddContact}
              aria-label={t('sidebar.addContact')}
              className="hover:bg-accent"
            >
              <UserPlus className="h-5 w-5" aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={onShareContact}
              aria-label={t('sidebar.shareContact')}
              className="hover:bg-accent"
            >
              <Share2 className="h-5 w-5" aria-hidden="true" />
            </Button>
            {onClose && (
              <Button
                variant="ghost"
                size="icon"
                onClick={onClose}
                aria-label={t('common.close')}
                className="hover:bg-accent"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>

        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <Input
            ref={searchInputRef}
            placeholder={t('sidebar.searchChats')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-9"
            aria-label={t('sidebar.searchChats')}
          />
        </div>
      </div>

      {/* Chat List */}
      <ScrollArea className="flex-1 overflow-y-auto" role="navigation" aria-label={t('chat.chatList')}>
        <div className="p-2">
          {filteredChats.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <MessageSquare className="h-12 w-12 mx-auto mb-3 opacity-50" aria-hidden="true" />
              <p>{t('sidebar.noChats')}</p>
              <p className="text-sm">{t('sidebar.addContactsToStart')}</p>
            </div>
          ) : (
            filteredChats.map(chat => (
              <div
                key={chat.id}
                className={`group w-full flex items-center gap-3 p-3 rounded-lg transition-colors ${
                  activeChat?.id === chat.id
                    ? 'bg-primary text-primary-foreground'
                    : 'hover:bg-accent'
                }`}
              >
                <button
                  onClick={() => handleChatClick(chat)}
                  className="flex-1 flex items-center gap-3 text-left"
                  aria-label={`${chat.contact?.name}, ${chat.contact?.status === 'online' ? t('common.online') : t('common.offline')}${chat.unreadCount > 0 ? `, ${t('sidebar.unreadMessages', { count: chat.unreadCount })}` : ''}`}
                  aria-current={activeChat?.id === chat.id ? 'page' : undefined}
                >
                <div className="relative">
                  <Avatar className="h-12 w-12">
                    <AvatarFallback>{getInitials(chat.contact?.name || '??')}</AvatarFallback>
                  </Avatar>
                  {chat.contact?.status === 'online' && (
                    <span
                      className="absolute bottom-0 right-0 h-3 w-3 rounded-full bg-teal-400 border-2 border-card"
                      aria-label={t('common.online')}
                      role="status"
                    />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-medium truncate">{chat.contact?.name}</p>
                    {chat.lastMessageTimestamp && (
                      <span className={`text-xs shrink-0 ${activeChat?.id === chat.id ? 'text-primary-foreground/70' : 'text-muted-foreground'}`}>
                        {formatTime(chat.lastMessageTimestamp)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    {/* Vorschau der letzten Nachricht statt „Online/Offline“ (M6/FR-014) */}
                    <p className={`text-sm truncate ${activeChat?.id === chat.id ? 'text-primary-foreground/70' : 'text-muted-foreground'}`}>
                      {chatPreviews[chat.id] ?? ''}
                    </p>
                    {chat.unreadCount > 0 && (
                      <Badge
                        variant={activeChat?.id === chat.id ? 'secondary' : 'default'}
                        className="text-xs shrink-0"
                        aria-label={t('sidebar.unreadMessages', { count: chat.unreadCount })}
                      >
                        {chat.unreadCount}
                      </Badge>
                    )}
                  </div>
                </div>
                </button>
                {/* Löschaktion ist immer sichtbar — auf Touch gibt es keinen Hover (H2/FR-009) */}
                <Button
                  variant="ghost"
                  size="icon"
                  className={`shrink-0 ${
                    activeChat?.id === chat.id ? 'text-primary-foreground hover:text-primary-foreground' : ''
                  }`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteChat?.(chat.id);
                  }}
                  aria-label={t('sidebar.deleteChat', { name: chat.contact?.name })}
                >
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              </div>
            ))
          )}
        </div>
      </ScrollArea>
    </div>
  );
}