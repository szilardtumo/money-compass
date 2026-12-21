import { env } from '@/lib/env';

import { FinanceChat } from './_components/finance-chat';

export default function AssistantPage() {
  return <FinanceChat isConfigured={Boolean(env.ANTHROPIC_API_KEY)} />;
}
