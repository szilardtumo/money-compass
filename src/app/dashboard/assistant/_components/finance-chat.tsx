'use client';

import { useChat } from '@ai-sdk/react';
import { UIMessage } from 'ai';
import { cn } from 'cn';
import {
  AlertTriangleIcon,
  ArrowUpIcon,
  CalendarIcon,
  CheckIcon,
  CircleCheckIcon,
  CopyIcon,
  LightbulbIcon,
  LoaderCircleIcon,
  PlaneIcon,
  RotateCcwIcon,
  SparklesIcon,
  SquareIcon,
  TrendingUpIcon,
  WalletIcon,
  WrenchIcon,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useRef, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { useAssistantChat } from '@/app/dashboard/_components/assistant-chat-provider';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from '@/components/ui/input-group';
import { Message, MessageContent, MessageFooter } from '@/components/ui/message';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller';
import { PageContent, PageHeader, PageHeaderTitle } from '@/components/ui/page-layout';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';

const QUICK_INSIGHTS = [
  {
    title: 'This month recap',
    description: 'Spending, income & baseline comparison',
    icon: CalendarIcon,
    prompt:
      'Give me a thorough breakdown of what happened with my money in my latest full month compared to my usual monthly average — where the most money went, any outliers, and what I can improve.',
  },
  {
    title: 'This year review',
    description: 'Normalized run rates, top categories & spikes',
    icon: TrendingUpIcon,
    prompt:
      'Analyze my finances for this year: check data completeness first, normalize monthly run rates against last year, verify whether big YoY category swings are real or partial-year artifacts, and highlight the biggest drivers and actionable takeaways.',
  },
  {
    title: 'Overall & net worth',
    description: 'Long-term trajectory & portfolio',
    icon: WalletIcon,
    prompt:
      'Give me an overall picture of my finances: net worth trajectory over time, account allocation, investment performance, and multi-year spending trends.',
  },
  {
    title: 'Outliers & anomalies',
    description: 'Unusual expenses & creeping categories',
    icon: AlertTriangleIcon,
    prompt:
      'Find my biggest spending outliers and unusual transactions over the last 12 months, and verify which categories or merchants genuinely crept up per active month.',
  },
  {
    title: 'Where to improve',
    description: 'Actionable ways to save more',
    icon: LightbulbIcon,
    prompt:
      'Separate my fixed commitments from discretionary spending, diagnose where my biggest leaks or cashflow timing issues are, and give me 3–5 concrete, high-impact improvements grounded in my actual numbers.',
  },
  {
    title: 'Trips & travel',
    description: 'Trip costs & share of budget',
    icon: PlaneIcon,
    prompt:
      'Summarize my trips and travel spending — which trips cost the most, cost per day/trip, and how much of my annual discretionary spending goes to travel.',
  },
];

const TOOL_LABELS: Record<string, { running: string; done: string; failed: string }> = {
  getDataCoverage: {
    running: 'Checking data coverage',
    done: 'Checked data coverage',
    failed: 'Failed to check data coverage',
  },
  getPeriodAnalytics: {
    running: 'Analyzing period summary',
    done: 'Analyzed period summary',
    failed: 'Failed to analyze period summary',
  },
  getSpendingTrend: {
    running: 'Analyzing spending trends',
    done: 'Analyzed spending trends',
    failed: 'Failed to analyze spending trends',
  },
  getCategoryOrMerchantHistory: {
    running: 'Verifying category/merchant history',
    done: 'Verified category/merchant history',
    failed: 'Failed to verify history',
  },
  findOutliersAndTransactions: {
    running: 'Checking transactions & outliers',
    done: 'Checked transactions & outliers',
    failed: 'Failed to check transactions',
  },
  getAccountsAndNetWorth: {
    running: 'Loading accounts & net worth',
    done: 'Loaded accounts & net worth',
    failed: 'Failed to load accounts & net worth',
  },
  getTrips: {
    running: 'Loading trips',
    done: 'Loaded trips',
    failed: 'Failed to load trips',
  },
  getInvestments: {
    running: 'Loading investment portfolio',
    done: 'Loaded investment portfolio',
    failed: 'Failed to load investment portfolio',
  },
  listCategoriesAndMerchants: {
    running: 'Looking up categories & merchants',
    done: 'Looked up categories & merchants',
    failed: 'Failed to look up categories & merchants',
  },
  categorizeMerchants: {
    running: 'Categorizing merchants',
    done: 'Categorized merchants',
    failed: 'Failed to categorize merchants',
  },
  categorizeTransactions: {
    running: 'Categorizing transactions',
    done: 'Categorized transactions',
    failed: 'Failed to categorize transactions',
  },
  renameMerchant: {
    running: 'Renaming merchant',
    done: 'Renamed merchant',
    failed: 'Failed to rename merchant',
  },
  createCategory: {
    running: 'Creating category',
    done: 'Created category',
    failed: 'Failed to create category',
  },
  assignTransactionsToTrip: {
    running: 'Updating trip transactions',
    done: 'Updated trip transactions',
    failed: 'Failed to update trip transactions',
  },
  createTrip: {
    running: 'Creating trip',
    done: 'Created trip',
    failed: 'Failed to create trip',
  },
};

type MessagePart = UIMessage['parts'][number];
type ToolPart = MessagePart & {
  toolCallId?: string;
  toolName?: string;
  state?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
};

function isToolPart(part: MessagePart): part is ToolPart {
  return part.type === 'dynamic-tool' || part.type.startsWith('tool-');
}

function getMessageText(message: UIMessage) {
  return message.parts
    .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n\n')
    .trim();
}

function getToolName(part: ToolPart) {
  return part.type === 'dynamic-tool'
    ? (part.toolName ?? 'tool')
    : part.type.startsWith('tool-')
      ? part.type.slice(5)
      : part.type;
}

function ReasoningRow({ text, running }: { text: string; running: boolean }) {
  const [open, setOpen] = useState<boolean>();

  if (!text.trim() && !running) {
    return (
      <TraceLine>
        <TraceIcon>
          <CircleCheckIcon />
        </TraceIcon>
        <TraceTitle>Thought</TraceTitle>
      </TraceLine>
    );
  }

  return (
    <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine status={running ? 'running' : undefined}>
          <TraceIcon>
            {running ? <LoaderCircleIcon className="animate-spin" /> : <CircleCheckIcon />}
          </TraceIcon>
          <TraceTitle>{running ? 'Thinking' : 'Thought'}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="whitespace-pre-wrap">{text}</TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

const MUTATION_TOOLS = new Set([
  'categorizeMerchants',
  'categorizeTransactions',
  'renameMerchant',
  'createCategory',
  'assignTransactionsToTrip',
  'createTrip',
]);

function getToolOutputError(output: unknown): string | null {
  if (
    output &&
    typeof output === 'object' &&
    'error' in output &&
    typeof (output as { error: unknown }).error === 'string'
  ) {
    return (output as { error: string }).error;
  }
  return null;
}

function ToolRow({ part, streaming }: { part: ToolPart; streaming: boolean }) {
  const name = getToolName(part);
  const labels = TOOL_LABELS[name] ?? {
    running: `Running ${name}`,
    done: `Ran ${name}`,
    failed: `Failed ${name}`,
  };

  if (part.state === 'output-available' || part.state === 'output-error') {
    const outputError = part.state === 'output-available' ? getToolOutputError(part.output) : null;
    const failed = part.state === 'output-error' || outputError !== null;
    const hasInput =
      part.input && typeof part.input === 'object' && Object.keys(part.input).length > 0;

    return (
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine status={failed ? 'error' : undefined}>
            <TraceIcon>
              <WrenchIcon />
            </TraceIcon>
            <TraceTitle>{failed ? labels.failed : labels.done}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          {failed ? (
            <p className="text-destructive">
              {outputError ?? part.errorText ?? 'Tool call failed.'}
            </p>
          ) : (
            <pre className="max-h-56 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-[11px] whitespace-pre-wrap">
              {hasInput ? `Input: ${JSON.stringify(part.input, null, 2)}\n\n` : ''}
              {JSON.stringify(part.output, null, 2)}
            </pre>
          )}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    );
  }

  return (
    <TraceLine status={streaming ? 'running' : 'error'}>
      <TraceIcon>
        {streaming ? <LoaderCircleIcon className="animate-spin" /> : <WrenchIcon />}
      </TraceIcon>
      <TraceTitle>{streaming ? labels.running : labels.failed}</TraceTitle>
    </TraceLine>
  );
}

function TraceSummary({ steps, streaming }: { steps: MessagePart[]; streaming: boolean }) {
  const [open, setOpen] = useState(false);

  const toolSteps = steps.filter(isToolPart);
  const runningTool = toolSteps.find(
    (part) => part.state !== 'output-available' && part.state !== 'output-error',
  );
  const runningReasoning = steps.find(
    (part) => part.type === 'reasoning' && part.state === 'streaming',
  );
  const hasFailedTool = toolSteps.some(
    (part) =>
      part.state === 'output-error' ||
      (part.state === 'output-available' && getToolOutputError(part.output) !== null),
  );

  const isRunning = streaming && (Boolean(runningTool) || Boolean(runningReasoning));
  const activeLabel = runningTool
    ? (TOOL_LABELS[getToolName(runningTool)]?.running ?? `Running ${getToolName(runningTool)}`)
    : runningReasoning
      ? 'Thinking'
      : toolSteps.length === 0
        ? 'Thought'
        : `Analyzed using ${toolSteps.length} ${toolSteps.length === 1 ? 'query' : 'queries'}`;

  return (
    <Trace className="mb-1">
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine
            status={isRunning ? 'running' : hasFailedTool ? 'error' : undefined}
            className="text-xs"
          >
            <TraceIcon>
              {isRunning ? (
                <LoaderCircleIcon className="animate-spin" />
              ) : hasFailedTool ? (
                <AlertTriangleIcon />
              ) : (
                <CircleCheckIcon />
              )}
            </TraceIcon>
            <TraceTitle>{activeLabel}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace className="gap-2 pt-1">
            {steps.map((part, index) => {
              if (part.type === 'reasoning') {
                return (
                  <ReasoningRow
                    key={`reasoning-${index}`}
                    text={part.text}
                    running={part.state === 'streaming'}
                  />
                );
              }
              if (isToolPart(part)) {
                return (
                  <ToolRow
                    key={part.toolCallId ?? `tool-${index}`}
                    part={part}
                    streaming={streaming}
                  />
                );
              }
              return null;
            })}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

const REMARK_PLUGINS = [remarkGfm];

const MARKDOWN_COMPONENTS: Components = {
  h1: ({ children }) => (
    <h2 className="mt-6 mb-2 text-lg font-semibold tracking-tight text-foreground">{children}</h2>
  ),
  h2: ({ children }) => (
    <h3 className="mt-7 mb-2.5 border-b pb-1.5 text-base font-semibold tracking-tight text-foreground">
      {children}
    </h3>
  ),
  h3: ({ children }) => (
    <h4 className="mt-5 mb-1.5 text-sm font-semibold text-foreground">{children}</h4>
  ),
  p: ({ children }) => <p className="leading-7">{children}</p>,
  ul: ({ children }) => <ul className="list-disc space-y-2 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal space-y-2 pl-5">{children}</ol>,
  li: ({ children }) => <li className="leading-7">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
  hr: () => <hr className="my-6 border-border" />,
  code: ({ children }) => (
    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
      {children}
    </code>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-4 rounded-r-lg border-l-2 border-primary/50 bg-muted/40 px-4 py-2.5 text-sm text-muted-foreground">
      {children}
    </blockquote>
  ),
  table: ({ children }) => (
    <div className="my-4 overflow-x-auto rounded-lg border">
      <table className="w-full border-collapse text-left text-sm tabular-nums">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="border-b bg-muted/50">{children}</thead>,
  tr: ({ children }) => <tr className="border-b last:border-b-0 hover:bg-muted/30">{children}</tr>,
  th: ({ children }) => (
    <th className="px-3.5 py-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground">
      {children}
    </th>
  ),
  td: ({ children }) => <td className="px-3.5 py-2.5">{children}</td>,
};

function ChatMarkdown({ content }: { content: string }) {
  return (
    <div className="space-y-4 text-[15px] leading-7 break-words text-foreground/90 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
      <Markdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
        {content}
      </Markdown>
    </div>
  );
}

function CopyReplyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
      timeoutRef.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API may be unavailable in insecure contexts
    }
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      icon={copied ? CheckIcon : CopyIcon}
      onClick={handleCopy}
      className="h-7 px-2 text-xs text-muted-foreground"
    >
      {copied ? 'Copied' : 'Copy'}
    </Button>
  );
}

interface FinanceChatProps {
  isConfigured: boolean;
  /** Render inside a drawer/sheet without owning the page header */
  embedded?: boolean;
}

export function FinanceChat({ isConfigured, embedded = false }: FinanceChatProps) {
  const router = useRouter();
  const { chat, refreshedToolCalls } = useAssistantChat();
  const [input, setInput] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  const { messages, sendMessage, regenerate, setMessages, status, stop, error, clearError } =
    useChat({ chat });

  // Refresh the active dashboard route whenever a mutation tool succeeds
  useEffect(() => {
    const latest = messages.at(-1);
    if (!latest || latest.role !== 'assistant') {
      return;
    }
    let shouldRefresh = false;
    for (const part of latest.parts) {
      if (!isToolPart(part) || part.state !== 'output-available') {
        continue;
      }
      const toolName = getToolName(part);
      if (!MUTATION_TOOLS.has(toolName) || getToolOutputError(part.output) !== null) {
        continue;
      }
      const callKey = part.toolCallId ?? `${latest.id}:${toolName}`;
      if (!refreshedToolCalls.has(callKey)) {
        refreshedToolCalls.add(callKey);
        shouldRefresh = true;
      }
    }
    if (shouldRefresh) {
      router.refresh();
    }
  }, [messages, refreshedToolCalls, router]);

  const busy = status === 'submitted' || status === 'streaming';
  const canSend = input.trim().length > 0 && isConfigured && !busy;

  const resetChat = () => {
    stop();
    setMessages([]);
    clearError();
  };

  const submitPrompt = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || !isConfigured || busy) {
      return;
    }
    clearError();
    setInput('');
    void sendMessage({ text: trimmed });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (canSend) {
      submitPrompt(input);
    }
  };

  const chatBody = (
    <div
      className={cn(
        'mx-auto flex w-full max-w-3xl flex-col gap-3',
        embedded ? 'h-full min-h-0' : 'h-[calc(100dvh-5.5rem)]',
      )}
    >
      {embedded && messages.length > 0 && (
        <div className="flex justify-end">
          <Button
            variant="ghost"
            size="sm"
            icon={RotateCcwIcon}
            className="h-7 px-2 text-xs text-muted-foreground"
            onClick={resetChat}
          >
            New chat
          </Button>
        </div>
      )}
      {!isConfigured && (
        <Alert>
          <AlertTriangleIcon />
          <AlertTitle>AI assistant not configured</AlertTitle>
          <AlertDescription>
            An administrator needs to configure the AI provider to enable insights and chat.
          </AlertDescription>
        </Alert>
      )}

      {error && (
        <Alert variant="destructive">
          <AlertTriangleIcon />
          <AlertTitle>Something went wrong</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{error.message}</span>
            {messages.length > 0 && !busy && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                icon={RotateCcwIcon}
                onClick={() => {
                  clearError();
                  void regenerate();
                }}
              >
                Retry
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {messages.length === 0 ? (
          <Empty className="h-full border-0 p-2 sm:p-6">
            <EmptyHeader className="max-w-md">
              <EmptyMedia variant="icon">
                <SparklesIcon />
              </EmptyMedia>
              <EmptyTitle>Financial insights & assistant</EmptyTitle>
              <EmptyDescription>
                Pick a quick insight below, ask any question about your finances, or ask me to
                categorize merchants, clean up uncategorized spend, or organize trips.
              </EmptyDescription>
            </EmptyHeader>

            <div
              className={cn(
                'grid w-full grid-cols-1 gap-2.5 text-left sm:grid-cols-2',
                !embedded && 'lg:grid-cols-3',
              )}
            >
              {QUICK_INSIGHTS.map((item) => (
                <button
                  key={item.title}
                  type="button"
                  disabled={!isConfigured || busy}
                  onClick={() => submitPrompt(item.prompt)}
                  className="flex flex-col gap-1.5 rounded-xl border bg-card p-3.5 text-left transition-colors hover:border-primary/40 hover:bg-accent/50 disabled:pointer-events-none disabled:opacity-50"
                >
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <item.icon className="size-4 shrink-0 text-primary" />
                    {item.title}
                  </div>
                  <p className="text-xs text-muted-foreground">{item.description}</p>
                </button>
              ))}
            </div>
          </Empty>
        ) : (
          <MessageScroller>
            <MessageScrollerViewport>
              <MessageScrollerContent aria-busy={busy} className="gap-6 px-1 py-4">
                {messages.map((message) => {
                  if (message.role === 'user') {
                    return (
                      <MessageScrollerItem key={message.id} messageId={message.id} scrollAnchor>
                        <Message align="end">
                          <MessageContent>
                            <Bubble align="end" variant="muted">
                              <BubbleContent className="whitespace-pre-wrap">
                                {getMessageText(message)}
                              </BubbleContent>
                            </Bubble>
                          </MessageContent>
                        </Message>
                      </MessageScrollerItem>
                    );
                  }

                  const streaming = busy && message === messages.at(-1);
                  const steps = message.parts.filter(
                    (part) => part.type === 'reasoning' || isToolPart(part),
                  );
                  const reply = getMessageText(message);

                  return (
                    <MessageScrollerItem key={message.id} messageId={message.id}>
                      <Message>
                        <MessageContent className="gap-3">
                          {steps.length > 0 && <TraceSummary steps={steps} streaming={streaming} />}
                          {reply ? (
                            <ChatMarkdown content={reply} />
                          ) : (
                            streaming &&
                            steps.length === 0 && (
                              <Trace>
                                <TraceLine status="running" className="text-xs">
                                  <TraceIcon>
                                    <LoaderCircleIcon className="animate-spin" />
                                  </TraceIcon>
                                  <TraceTitle>Thinking</TraceTitle>
                                </TraceLine>
                              </Trace>
                            )
                          )}
                          {reply && !streaming && (
                            <MessageFooter className="px-0">
                              <CopyReplyButton text={reply} />
                            </MessageFooter>
                          )}
                        </MessageContent>
                      </Message>
                    </MessageScrollerItem>
                  );
                })}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton />
          </MessageScroller>
        )}
      </div>

      <form ref={formRef} onSubmit={handleSubmit} className="shrink-0">
        <InputGroup>
          <InputGroupTextarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            disabled={!isConfigured}
            placeholder="Ask about your spending, outliers, net worth, or investments..."
            aria-label="Message"
            className="min-h-14"
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                return;
              }
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                formRef.current?.requestSubmit();
              }
            }}
          />
          <InputGroupAddon align="block-end" className="pt-1">
            {busy ? (
              <InputGroupButton
                type="button"
                variant="secondary"
                size="icon-sm"
                onClick={stop}
                aria-label="Stop generating"
                className="ml-auto"
              >
                <SquareIcon />
                <span className="sr-only">Stop</span>
              </InputGroupButton>
            ) : (
              <InputGroupButton
                type="submit"
                variant="default"
                size="icon-sm"
                disabled={!canSend}
                aria-label="Send message"
                className="ml-auto"
              >
                <ArrowUpIcon />
                <span className="sr-only">Send</span>
              </InputGroupButton>
            )}
          </InputGroupAddon>
        </InputGroup>
      </form>
    </div>
  );

  return (
    <MessageScrollerProvider>
      {embedded ? (
        chatBody
      ) : (
        <>
          <PageHeader className="pr-4">
            <PageHeaderTitle>Assistant</PageHeaderTitle>
            {messages.length > 0 && (
              <Button variant="outline" size="sm" icon={RotateCcwIcon} onClick={resetChat}>
                New chat
              </Button>
            )}
          </PageHeader>
          <PageContent>{chatBody}</PageContent>
        </>
      )}
    </MessageScrollerProvider>
  );
}
