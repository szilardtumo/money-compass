'use client';

import { Chat } from '@ai-sdk/react';
import { DefaultChatTransport, UIMessage } from 'ai';
import { createContext, useContext, useState } from 'react';

interface AssistantChatContextValue {
  chat: Chat<UIMessage>;
  refreshedToolCalls: Set<string>;
}

const AssistantChatContext = createContext<AssistantChatContextValue | null>(null);

/**
 * Provides a single dashboard-scoped Chat instance so conversations persist
 * across route transitions and when expanding the drawer to /dashboard/assistant.
 */
export function AssistantChatProvider({ children }: { children: React.ReactNode }) {
  const [value] = useState<AssistantChatContextValue>(() => ({
    chat: new Chat<UIMessage>({
      transport: new DefaultChatTransport({ api: '/api/chat' }),
    }),
    refreshedToolCalls: new Set<string>(),
  }));

  return <AssistantChatContext.Provider value={value}>{children}</AssistantChatContext.Provider>;
}

export function useAssistantChat() {
  const context = useContext(AssistantChatContext);
  if (!context) {
    throw new Error('useAssistantChat must be used within an AssistantChatProvider.');
  }
  return context;
}
