import { DialogsProvider } from '@/components/dialogs/dialogs-provider';
import { NavigationProgressProvider } from '@/components/navigation-progress';
import { PageLayout } from '@/components/ui/page-layout';
import { ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { env } from '@/lib/env';

import { AssistantChatProvider } from './_components/assistant-chat-provider';
import { AssistantSheet } from './_components/assistant-sheet';
import { Navbar } from './_components/navbar';

export default function DashboardLayout({ children, drawer }: LayoutProps<'/dashboard'>) {
  return (
    <NavigationProgressProvider>
      <DialogsProvider>
        <ResizablePanelGroup
          orientation="horizontal"
          className="h-full min-h-screen items-stretch max-sm:[&>#navbar-panel]:hidden!"
        >
          <Navbar />
          <ResizablePanel id="main-panel" defaultSize="80%">
            <AssistantChatProvider>
              <PageLayout>
                <div className="absolute top-0 right-4 z-10 flex h-14 items-center">
                  <AssistantSheet isConfigured={Boolean(env.ANTHROPIC_API_KEY)} />
                </div>
                {children}
              </PageLayout>
            </AssistantChatProvider>
          </ResizablePanel>
        </ResizablePanelGroup>
        {drawer}
      </DialogsProvider>
    </NavigationProgressProvider>
  );
}
