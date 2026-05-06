"use client";

import { useRef, useState, useEffect, useMemo, useCallback } from "react";
import { AnimatePresence, motion } from "framer-motion";
import ReactMarkdown from "react-markdown";
import { sendChatMessage } from "@/lib/api";
import type { ChatMessage } from "@/lib/types";
import { useAiCapabilities } from "@/lib/ai-capabilities-context";
import { AiFeatureDisabledPanel } from "@/components/dashboard/AiFeatureDisabledPanel";
import {
  buildEngineerChatPrompts,
  possessiveDriverLabel,
  SUGGESTED_PROMPT_ROTATE_MS,
} from "@/lib/driver-suggested-prompts";

interface Props {
  driverCode: string;
  currentLap: number;
  isRaceLoaded: boolean;
  /** Playhead snapshot (e.g. Engineer tab) — sectors/gaps override markdown for “current” answers. */
  liveReplaySnapshot?: Record<string, unknown> | null;
  title?: string;
  loadedEmptyState?: string;
  unloadedEmptyState?: string;
  loadedPlaceholder?: string;
  /** When true (default), empty chat shows rotating suggestion chips like Driver Insights. */
  enableSuggestedPrompts?: boolean;
}

function normalizeAssistantReply(reply: string): string {
  const unwrapped = reply
    .replace(/^\s*<result>\s*/i, "")
    .replace(/\s*<\/result>\s*$/i, "");
  return unwrapped.trim();
}

export default function ChatInterface({
  driverCode,
  currentLap,
  isRaceLoaded,
  liveReplaySnapshot = null,
  title = "Race Engineer Chat",
  loadedEmptyState = 'Ask your race engineer anything — "Should we pit?", "What\'s the gap to P1?"',
  unloadedEmptyState = "Load a race to start chatting",
  loadedPlaceholder = "Ask your race engineer...",
  enableSuggestedPrompts = true,
}: Props) {
  const { aiEnabled } = useAiCapabilities();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [suggestedPromptIndex, setSuggestedPromptIndex] = useState(0);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const rotationPausedRef = useRef(false);

  const suggestedPrompts = useMemo(
    () => buildEngineerChatPrompts(driverCode),
    [driverCode],
  );
  const suggestedPromptCount = suggestedPrompts.length;
  const { who } = possessiveDriverLabel(driverCode);

  const emptyChatIdle =
    messages.length === 0 && !loading && isRaceLoaded && aiEnabled === true;

  useEffect(() => {
    if (suggestedPromptCount < 1 || !enableSuggestedPrompts) return;
    setSuggestedPromptIndex(Math.floor(Math.random() * suggestedPromptCount));
  }, [driverCode, suggestedPromptCount, enableSuggestedPrompts]);

  useEffect(() => {
    if (!emptyChatIdle || !enableSuggestedPrompts || suggestedPromptCount < 1) return;
    const id = window.setInterval(() => {
      if (rotationPausedRef.current) return;
      setSuggestedPromptIndex((i) => (i + 1) % suggestedPromptCount);
    }, SUGGESTED_PROMPT_ROTATE_MS);
    return () => window.clearInterval(id);
  }, [emptyChatIdle, driverCode, suggestedPromptCount, enableSuggestedPrompts]);

  const applySuggestedPrompt = useCallback((text: string, index: number) => {
    setInput(text);
    setSuggestedPromptIndex(index);
    rotationPausedRef.current = true;
    inputRef.current?.focus();
    window.setTimeout(() => {
      rotationPausedRef.current = false;
    }, 14_000);
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSend = async () => {
    if (aiEnabled !== true || !input.trim() || loading || !isRaceLoaded) return;

    const userMsg: ChatMessage = {
      role: "user",
      content: input.trim(),
      lap: currentLap,
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setLoading(true);

    try {
      const response = await sendChatMessage(
        userMsg.content,
        driverCode,
        currentLap,
        messages,
        true,
        liveReplaySnapshot,
      );
      const assistantMsg: ChatMessage = {
        role: "assistant",
        content: normalizeAssistantReply(response.reply),
        lap: response.lap_used ?? currentLap,
        tools_used: response.tools_used,
        route: response.route,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (e: any) {
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: `Error: ${e.message}`,
          lap: currentLap,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  if (aiEnabled === false) {
    return (
      <div className="flex h-full min-h-0 flex-col" aria-label={title}>
        <AiFeatureDisabledPanel variant="engineer" featureLabel={title} className="h-full min-h-[200px]" />
      </div>
    );
  }

  if (aiEnabled === null) {
    return (
      <div
        className="flex h-full min-h-[180px] flex-col items-center justify-center gap-3 px-2 text-center"
        aria-label={title}
      >
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        <p className="text-xs text-muted-foreground">Checking AI configuration…</p>
      </div>
    );
  }

  const showSuggestionGrid =
    enableSuggestedPrompts && isRaceLoaded && suggestedPromptCount > 0;

  return (
    <div className="flex h-full min-h-0 flex-col" aria-label={title}>
      <div className="mb-3 flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-thin">
        {messages.length === 0 && isRaceLoaded && showSuggestionGrid ? (
          <div className="flex w-full flex-1 flex-col justify-center px-0.5 py-4">
            <div className="text-center">
              <p className="mx-auto max-w-lg px-1 text-xs font-medium text-muted-foreground sm:text-sm">
                Ask about {who} — answers use live replay through lap {currentLap}.
              </p>
              <div className="relative mx-auto mt-3 min-h-[9.5rem] w-full max-w-full overflow-hidden sm:min-h-[5rem]">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={suggestedPromptIndex}
                    initial={{ opacity: 0, y: 14 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -12 }}
                    transition={{ duration: 0.38, ease: [0.22, 1, 0.36, 1] }}
                    className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                  >
                    {[0, 1].map((offset) => {
                      const idx = (suggestedPromptIndex + offset) % suggestedPromptCount;
                      const prompt = suggestedPrompts[idx] ?? "";
                      return (
                        <button
                          key={`${suggestedPromptIndex}-${offset}-${idx}`}
                          type="button"
                          title="Add this text to the message field"
                          onClick={() => applySuggestedPrompt(prompt, idx)}
                          className="rounded-xl border border-border/50 bg-muted/30 px-3 py-2.5 text-left text-sm font-medium leading-snug text-foreground transition-colors hover:bg-muted/45 sm:min-h-[4.25rem] sm:px-4 sm:py-3 dark:border-border/40 dark:bg-muted/20 dark:hover:bg-muted/35"
                        >
                          {prompt}
                        </button>
                      );
                    })}
                  </motion.div>
                </AnimatePresence>
              </div>
            </div>
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center px-2 py-8">
            <p className="max-w-md text-center text-xs text-muted-foreground">
              {isRaceLoaded ? loadedEmptyState : unloadedEmptyState}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {messages.map((msg, i) => (
              <div
                key={i}
                className={`flex ${
                  msg.role === "user" ? "justify-end" : "justify-start"
                }`}
              >
                <div
                  className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${
                    msg.role === "user"
                      ? "bg-primary text-primary-foreground"
                      : "bg-card border border-border"
                  }`}
                >
                  {msg.lap && (
                    <span className="mb-1 block text-[10px] opacity-60">
                      Lap {msg.lap}
                    </span>
                  )}
                  {msg.role === "assistant" ? (
                    <div className="prose prose-sm max-w-none dark:prose-invert prose-p:my-1 prose-ul:my-1 prose-ol:my-1">
                      <ReactMarkdown>{msg.content}</ReactMarkdown>
                    </div>
                  ) : (
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  )}
                  {msg.tools_used && msg.tools_used.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {msg.route && (
                        <span className="inline-block rounded bg-muted px-1.5 py-0.5 text-[9px] text-muted-foreground">
                          {msg.route}
                        </span>
                      )}
                      {msg.tools_used.map((tool, j) => (
                        <span
                          key={j}
                          className="inline-block rounded bg-muted px-1.5 py-0.5 text-[9px] text-muted-foreground"
                        >
                          {tool}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}

            {loading && (
              <div className="flex justify-start">
                <div className="rounded-lg border border-border bg-card px-3 py-2 text-sm">
                  <span className="animate-pulse text-muted-foreground">
                    Analyzing race data...
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      <div className="flex gap-2">
        <input
          ref={inputRef}
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && handleSend()}
          placeholder={
            isRaceLoaded
              ? loadedPlaceholder
              : "Load a race first"
          }
          disabled={!isRaceLoaded || loading}
          className="flex-1 rounded-md border border-border bg-background px-3 py-2 text-sm placeholder:text-muted-foreground disabled:opacity-50"
        />
        <button
          type="button"
          onClick={handleSend}
          disabled={!isRaceLoaded || loading || !input.trim()}
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          Send
        </button>
      </div>
    </div>
  );
}
