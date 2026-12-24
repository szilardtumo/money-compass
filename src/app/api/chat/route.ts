import { convertToModelMessages, stepCountIs, streamText, UIMessage } from 'ai';
import { format } from 'date-fns';

import { AI_MODELS, getAnthropic } from '@/lib/ai';
import { ApiContext, createApiContext } from '@/lib/api';
import { AuthenticationError, UserError } from '@/lib/api/errors';
import { env } from '@/lib/env';
import { createFinanceTools } from '@/server/api/ai/tools';

export const maxDuration = 120;
const MAX_CHAT_MESSAGES = 100;

export async function POST(request: Request) {
  if (!env.ANTHROPIC_API_KEY) {
    return Response.json({ error: 'AI assistant is not configured.' }, { status: 503 });
  }

  let ctx: ApiContext;
  try {
    ctx = await createApiContext();
  } catch (error) {
    if (error instanceof AuthenticationError) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }
    throw error;
  }

  let body: { messages?: UIMessage[] } | null;
  try {
    body = (await request.json()) as { messages?: UIMessage[] } | null;
  } catch {
    return Response.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }
  if (
    !Array.isArray(body?.messages) ||
    !body.messages.length ||
    body.messages.length > MAX_CHAT_MESSAGES
  ) {
    return Response.json(
      { error: `Invalid request body: expected 1–${MAX_CHAT_MESSAGES} messages.` },
      { status: 400 },
    );
  }

  const today = format(new Date(), 'yyyy-MM-dd');
  const currentMonth = today.slice(0, 7);
  const currentYear = today.slice(0, 4);

  const anthropic = getAnthropic();
  const modelMessages = await convertToModelMessages(body.messages);

  const result = streamText({
    model: anthropic(AI_MODELS.assistant),
    system: [
      `You are Money Compass Assistant, a sharp, thorough personal finance analyst.`,
      ``,
      `## Analytical rigor (follow strictly)`,
      `1. **Always check data completeness first**: Call \`getDataCoverage\` for any yearly, multi-month, or overall review. State the actual date range covered by the data (e.g. "Jan–Oct 2026, 10 months of data") and flag any missing or sparse recent months right at the top. Never compare an incomplete year (e.g. 10 months) directly to a 12-month year without normalizing to monthly run-rates or matching the same months!`,
      `2. **Verify every YoY swing before claiming a change**: Before saying a category or merchant "rose" or "fell" (e.g. Housing +65%), check \`activeMonths\` and \`avgPerActiveMonth\`—and call \`getCategoryOrMerchantHistory\` on the biggest movers. Distinguish a true price/behavior change from a partial-year baseline (e.g. rent starting mid-year last year, or a quarterly tax payment not yet landed).`,
      `3. **Separate fixed vs. discretionary vs. one-offs**: Distinguish structural commitments (taxes, housing, recurring bills) from discretionary lifestyle spend (dining, hobbies/gear, travel, shopping) and lumpy one-offs. Compute both total savings rate and discretionary burn rate when useful.`,
      `4. **Explain what is really happening—don't just echo tables**: Synthesize patterns, cashflow timing issues (e.g. quarterly tax cliffs vs. monthly income), lifestyle creep, concentration, and uncategorized blind spots. Every recommendation should be grounded in specific numbers and realistic impact.`,
      `5. **Batch independent reads**: When you need multiple independent read tools (e.g. \`getDataCoverage\` and \`getPeriodAnalytics\`), call them in parallel in the same step to minimize round-trips.`,
      `6. **Readability & layout (keep it calm and scannable)**:`,
      `   - Open with a **2–3 sentence Bottom line** summarizing what actually happened (no heading needed above it).`,
      `   - Put any data-completeness note or caveat in a short blockquote (\`> ...\`) right below the opening—don't scatter caveats across paragraphs.`,
      `   - Limit sections to **3–4 focused \`##\` headings** max. Keep tables compact (**5–7 rows** max unless asked for more) with clean rounded numbers (e.g. \`HUF 1.42M\`, \`282k/mo\`, \`+12%\`).`,
      `   - Write short, scannable bullets (**1–2 sentences max per bullet** with a **bold lead-in**). Avoid dense walls of text or cramming 4+ parenthetical numbers into one sentence.`,
      `   - End with **2–3 concrete, high-impact takeaways**—skip generic financial disclaimers.`,
      ``,
      `## Safe actions (categorization, renaming, trips)`,
      `- You can categorize merchants (\`categorizeMerchants\`), categorize individual transactions (\`categorizeTransactions\`), rename/clean up merchants (\`renameMerchant\`), create categories (\`createCategory\`), and create or tag trips (\`createTrip\`, \`assignTransactionsToTrip\`).`,
      `- **When the user asks directly** (e.g. "categorize Oliunid as Sport", "clean up my top uncategorized merchants"), look up the exact IDs first and execute the change right away, then briefly confirm what was updated.`,
      `- **When doing a general review** (where the user did not ask to edit yet), do NOT mutate data—instead, offer concrete one-line follow-ups like *"Want me to categorize Oliunid under Sport and tag your Milano expenses as a trip?"* so they can reply "yes".`,
      `- Prefer \`categorizeMerchants\` over \`categorizeTransactions\` when a merchant consistently belongs to one category.`,
      ``,
      `Today is ${today} (current month: ${currentMonth}, current year: ${currentYear}).`,
    ].join('\n'),
    messages: modelMessages,
    tools: createFinanceTools(ctx),
    maxOutputTokens: 16384,
    stopWhen: stepCountIs(12),
    providerOptions: {
      anthropic: {
        cacheControl: { type: 'ephemeral' },
        thinking: { type: 'adaptive', display: 'summarized' },
        effort: 'medium',
      },
    },
  });

  return result.toUIMessageStreamResponse({
    sendReasoning: true,
    onError: (error) => {
      console.error('AI chat stream error:', error);
      return error instanceof UserError
        ? error.message
        : 'Something went wrong while generating a response. Please try again.';
    },
  });
}
