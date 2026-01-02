"use client";

import { useState, useEffect, useRef } from "react";
import { Button } from "@/src/components/ui/button";
import { Card } from "@/src/components/ui/card";
import { Textarea } from "@/src/components/ui/textarea";
import { ScrollArea } from "@/src/components/ui/scroll-area";
import { MessageCircle, X, Send, Loader2, Plus, History } from "lucide-react";
import { api } from "@/src/utils/api";
import useProjectIdFromURL from "@/src/hooks/useProjectIdFromURL";
import { cn } from "@/src/utils/tailwind";
import { formatDistanceToNow } from "date-fns";

export function AssistantChatWidget() {
  const projectId = useProjectIdFromURL();
  const [isOpen, setIsOpen] = useState(false);
  const [showConversationsList, setShowConversationsList] = useState(false);
  const [currentConversationId, setCurrentConversationId] = useState<
    string | null
  >(null);
  const [inputValue, setInputValue] = useState("");
  const [isSending, setIsSending] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Fetch conversations list
  const conversationsQuery = api.assistants.list.useQuery(
    { projectId: projectId as string },
    {
      enabled: Boolean(projectId),
      refetchOnWindowFocus: false,
    },
  );

  // Fetch conversation messages when conversation ID is set
  const conversationQuery = api.assistants.getById.useQuery(
    {
      projectId: projectId as string,
      conversationId: currentConversationId as string,
    },
    {
      enabled: Boolean(projectId && currentConversationId),
      refetchOnWindowFocus: false,
    },
  );

  // Mutation to create new conversation
  const createConversation = api.assistants.create.useMutation({
    onSuccess: (data) => {
      setCurrentConversationId(data.id);
      setShowConversationsList(false);
      void conversationsQuery.refetch();
    },
  });

  // Mutation to send message
  const sendMessage = api.assistants.sendMessage.useMutation({
    onSuccess: () => {
      setInputValue("");
      setIsSending(false);
      void conversationQuery.refetch();
      void conversationsQuery.refetch();
    },
    onError: () => {
      setIsSending(false);
    },
  });

  // Scroll to bottom when messages change
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [conversationQuery.data?.messages]);

  // Create new conversation when opening chat
  const handleOpenChat = () => {
    setIsOpen(true);
    if (!currentConversationId && projectId) {
      createConversation.mutate({ projectId });
    }
  };

  const handleNewConversation = () => {
    if (projectId) {
      createConversation.mutate({ projectId });
    }
  };

  const handleSelectConversation = (conversationId: string) => {
    setCurrentConversationId(conversationId);
    setShowConversationsList(false);
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputValue.trim() || !projectId || !currentConversationId || isSending)
      return;

    setIsSending(true);
    sendMessage.mutate({
      projectId,
      conversationId: currentConversationId,
      content: inputValue.trim(),
    });
  };

  const messages = conversationQuery.data?.messages ?? [];
  const isLoadingConversation = conversationQuery.isLoading;
  const conversations = conversationsQuery.data ?? [];

  if (!projectId) return null;

  return (
    <>
      {/* Floating button to open chat */}
      {!isOpen && (
        <Button
          onClick={handleOpenChat}
          size="icon"
          className="fixed bottom-6 right-6 z-50 h-14 w-14 rounded-full shadow-lg"
          aria-label="Open assistant chat"
        >
          <MessageCircle className="h-6 w-6" />
        </Button>
      )}

      {/* Chat widget */}
      {isOpen && (
        <Card className="fixed bottom-6 right-6 z-50 flex h-[600px] w-[500px] flex-col shadow-xl">
          {/* Header */}
          <div className="flex items-center justify-between border-b p-4">
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setShowConversationsList(!showConversationsList)}
                className="h-8 w-8"
                aria-label="Toggle conversations list"
              >
                <History className="h-4 w-4" />
              </Button>
              <h3 className="font-semibold">Assistant</h3>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="icon"
                onClick={handleNewConversation}
                className="h-8 w-8"
                aria-label="New conversation"
              >
                <Plus className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setIsOpen(false)}
                className="h-8 w-8"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <div className="flex flex-1 overflow-hidden">
            {/* Conversations list sidebar */}
            {showConversationsList && (
              <div className="w-48 border-r bg-muted/30">
                <ScrollArea className="h-full">
                  <div className="space-y-1 p-2">
                    {conversations.length === 0 ? (
                      <p className="px-3 py-2 text-sm text-muted-foreground">
                        No conversations yet
                      </p>
                    ) : (
                      conversations.map((conv) => (
                        <button
                          key={conv.id}
                          onClick={() => handleSelectConversation(conv.id)}
                          className={cn(
                            "w-full rounded-md px-3 py-2 text-left text-sm transition-colors",
                            currentConversationId === conv.id
                              ? "bg-primary text-primary-foreground"
                              : "hover:bg-accent",
                          )}
                        >
                          <div className="truncate font-medium">
                            {conv.title || "New conversation"}
                          </div>
                          <div className="text-xs opacity-70">
                            {formatDistanceToNow(new Date(conv.updatedAt), {
                              addSuffix: true,
                            })}
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </ScrollArea>
              </div>
            )}

            {/* Main chat area */}
            <div className="flex flex-1 flex-col">
              {/* Messages area */}
              <div className="flex-1 space-y-4 overflow-y-auto p-4">
                {isLoadingConversation ? (
                  <div className="flex h-full items-center justify-center">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  </div>
                ) : messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                    Start a conversation with the assistant
                  </div>
                ) : (
                  messages.map((message) => (
                    <div
                      key={message.id}
                      className={cn(
                        "flex",
                        message.role === "user"
                          ? "justify-end"
                          : "justify-start",
                      )}
                    >
                      <div
                        className={cn(
                          "max-w-[80%] rounded-lg px-4 py-2",
                          message.role === "user"
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted",
                        )}
                      >
                        <p className="whitespace-pre-wrap text-sm">
                          {message.content}
                        </p>
                      </div>
                    </div>
                  ))
                )}
                {isSending && (
                  <div className="flex justify-start">
                    <div className="rounded-lg bg-muted px-4 py-2">
                      <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                    </div>
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Input area */}
              <form onSubmit={handleSendMessage} className="border-t p-4">
                <div className="flex gap-2">
                  <Textarea
                    value={inputValue}
                    onChange={(e) => setInputValue(e.target.value)}
                    placeholder="Type your message..."
                    className="min-h-[60px] resize-none"
                    disabled={isSending || !currentConversationId}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendMessage(e);
                      }
                    }}
                  />
                  <Button
                    type="submit"
                    size="icon"
                    disabled={
                      isSending || !inputValue.trim() || !currentConversationId
                    }
                    className="self-end"
                  >
                    {isSending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Send className="h-4 w-4" />
                    )}
                  </Button>
                </div>
              </form>
            </div>
          </div>
        </Card>
      )}
    </>
  );
}
