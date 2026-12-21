'use client';

import { Chat } from '@ai-sdk/react';
import { DefaultChatTransport, UIMessage } from 'ai';
import { createContext, useContext, useState } from 'react';

const AssistantChatContext = createContext<Chat<UIMessage> | null>(null);

/**
 * Provides a single dashboard-scoped Chat instance so conversations persist
 * across route transitions and when expanding the drawer to /dashboard/assistant.
 */
export function AssistantChatProvider({ children }: { children: React.ReactNode }) {
  const [chat] = useState(
    () =>
      new Chat<UIMessage>({
        transport: new DefaultChatTransport({ api: '/api/chat' }),
      }),
  );

  return <AssistantChatContext.Provider value={chat}>{children}</AssistantChatContext.Provider>;
}

export function useAssistantChat() {
  return useContext(AssistantChatContext);
}
