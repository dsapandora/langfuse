import { z } from "zod/v4";
import { randomBytes } from "crypto";
import {
  createTRPCRouter,
  protectedProjectProcedure,
} from "@/src/server/api/trpc";
import { throwIfNoProjectAccess } from "@/src/features/rbac/utils/checkProjectAccess";
import { TRPCError } from "@trpc/server";
import { prisma } from "@langfuse/shared/src/db";
import {
  LLMApiKeySchema,
  fetchLLMCompletion,
  LangfuseInternalTraceEnvironment,
  ChatMessageType,
  ChatMessageRole,
  type ChatMessage,
  logger,
  LLMAdapter,
  isLLMCompletionError,
  type LLMToolDefinition,
  type ToolCallResponse,
  getTracesTableCount,
  getObservationsTableCount,
} from "@langfuse/shared/src/server";
import { encrypt } from "@langfuse/shared/encryption";

// Default model for assistant chat (using latest Claude model)
const DEFAULT_MODEL = "claude-sonnet-4-5-20250929";

/**
 * Get Anthropic API key from project or environment variables
 */
async function getAnthropicApiKey(projectId: string) {
  // Try to get API key from project first
  const llmApiKey = await prisma.llmApiKeys.findFirst({
    where: {
      projectId,
      provider: "anthropic",
    },
  });

  if (llmApiKey) {
    const parsedKey = LLMApiKeySchema.safeParse(llmApiKey);
    if (parsedKey.success) {
      return parsedKey.data;
    }
  }

  // Fallback to environment variable for development
  const envApiKey = process.env.ANTHROPIC_API_KEY;
  if (envApiKey) {
    return {
      secretKey: encrypt(envApiKey),
      provider: "anthropic" as const,
      adapter: LLMAdapter.Anthropic,
      baseURL: undefined,
      config: {},
    };
  }

  throw new TRPCError({
    code: "BAD_REQUEST",
    message:
      "No Anthropic API key found. Please add one in project settings or set ANTHROPIC_API_KEY environment variable.",
  });
}

/**
 * Get project statistics (traces and observations count)
 */
async function getProjectStats(projectId: string): Promise<{
  tracesCount: number;
  observationsCount: number;
}> {
  const [tracesCount, observationsCount] = await Promise.all([
    getTracesTableCount({
      projectId,
      filter: [],
      searchType: [],
      limit: 1,
      page: 0,
    }),
    getObservationsTableCount({
      projectId,
      filter: [],
      searchType: [],
      limit: 1,
      page: 0,
    }),
  ]);

  return {
    tracesCount,
    observationsCount,
  };
}

/**
 * Convert conversation messages to ChatMessage format for LLM
 * Handles system messages, user messages, assistant messages, and tool results
 */
function formatMessagesForLLM(
  messages: Array<
    | { role: string; content: string }
    | { type: ChatMessageType; role: ChatMessageRole; content: string }
    | {
        type: ChatMessageType.ToolResult;
        role: ChatMessageRole.Tool;
        content: string;
        toolCallId: string;
      }
  >,
): ChatMessage[] {
  return messages.map((msg) => {
    // If already formatted as ChatMessage (system message or tool result), return as-is
    if ("type" in msg) {
      if (
        msg.type === ChatMessageType.System ||
        msg.type === ChatMessageType.ToolResult
      ) {
        return msg as ChatMessage;
      }
    }

    // Format user or assistant messages
    if ("role" in msg && msg.role === "user") {
      return {
        type: ChatMessageType.User,
        role: ChatMessageRole.User,
        content: msg.content,
      };
    }
    return {
      type: ChatMessageType.AssistantText,
      role: ChatMessageRole.Assistant,
      content: msg.content,
    };
  });
}

export const assistantsRouter = createTRPCRouter({
  // List all conversations for the current user in the project
  list: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
      }),
    )
    .query(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "project:read",
      });

      const conversations = await ctx.prisma.conversation.findMany({
        where: {
          projectId: input.projectId,
          userId: ctx.session.user.id,
        },
        orderBy: {
          updatedAt: "desc",
        },
        select: {
          id: true,
          title: true,
          createdAt: true,
          updatedAt: true,
          _count: {
            select: {
              messages: true,
            },
          },
        },
      });

      return conversations;
    }),

  // Get a specific conversation with all its messages
  getById: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        conversationId: z.string(),
      }),
    )
    .query(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "project:read",
      });

      const conversation = await ctx.prisma.conversation.findFirst({
        where: {
          id: input.conversationId,
          projectId: input.projectId,
          userId: ctx.session.user.id,
        },
        include: {
          messages: {
            orderBy: {
              createdAt: "asc",
            },
          },
        },
      });

      if (!conversation) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Conversation not found",
        });
      }

      return conversation;
    }),

  // Create a new conversation
  create: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        title: z.string().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "project:read",
      });

      const conversation = await ctx.prisma.conversation.create({
        data: {
          projectId: input.projectId,
          userId: ctx.session.user.id,
          title: input.title ?? null,
        },
      });

      return conversation;
    }),

  // Send a message in a conversation and get assistant response
  sendMessage: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        conversationId: z.string(),
        content: z.string().min(1),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "project:read",
      });

      // Verify conversation exists and belongs to user
      const conversation = await ctx.prisma.conversation.findFirst({
        where: {
          id: input.conversationId,
          projectId: input.projectId,
          userId: ctx.session.user.id,
        },
        include: {
          messages: {
            orderBy: {
              createdAt: "asc",
            },
          },
        },
      });

      if (!conversation) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Conversation not found",
        });
      }

      // Save user message
      const userMessage = await ctx.prisma.conversationMessage.create({
        data: {
          conversationId: input.conversationId,
          role: "user",
          content: input.content,
        },
      });

      // Generate title from first message if not set
      if (!conversation.title && conversation.messages.length === 0) {
        await ctx.prisma.conversation.update({
          where: { id: input.conversationId },
          data: {
            title: input.content.slice(0, 100),
          },
        });
      }

      // Get API key
      const apiKey = await getAnthropicApiKey(input.projectId);

      // Prepare messages for LLM
      // Add system message with Langfuse context if this is the first message
      const isFirstMessage = conversation.messages.length === 0;
      const systemMessage = isFirstMessage
        ? {
            type: ChatMessageType.System,
            role: ChatMessageRole.System,
            content:
              "You are an AI assistant integrated into Langfuse, an open-source LLM engineering platform. Langfuse helps teams develop, monitor, evaluate, and debug AI applications. You can help users understand how to use Langfuse features, analyze their traces and observations, and provide guidance on LLM engineering best practices. You have access to tools to get project statistics when needed.",
          }
        : null;

      // Define available tools
      const tools: LLMToolDefinition[] = [
        {
          name: "get_project_stats",
          description:
            "Get basic statistics about the project including total number of traces and observations. Use this when users ask about their project metrics, trace counts, or observation counts.",
          parameters: {
            type: "object",
            properties: {},
            required: [],
          },
        },
      ];

      const allMessages = [
        ...(systemMessage ? [systemMessage] : []),
        ...conversation.messages.map((m) => ({
          role: m.role,
          content: m.content,
        })),
        { role: "user" as const, content: input.content },
      ];
      let formattedMessages = formatMessagesForLLM(allMessages);

      // Generate trace ID for this LLM call
      const traceId = randomBytes(16).toString("hex");

      try {
        // Call LLM with tools
        let assistantResponse = await fetchLLMCompletion({
          llmConnection: apiKey,
          messages: formattedMessages,
          modelParams: {
            provider: "anthropic",
            model: DEFAULT_MODEL,
            adapter: LLMAdapter.Anthropic,
          },
          streaming: false,
          tools,
          traceSinkParams: {
            targetProjectId: input.projectId,
            traceId,
            traceName: `Assistant Message: ${input.conversationId.slice(0, 8)}`,
            environment: LangfuseInternalTraceEnvironment.Assistant,
            userId: ctx.session.user.id,
            metadata: {
              conversation_id: input.conversationId,
            },
          },
        });

        // Handle tool calls if LLM requested to use a tool
        if (
          typeof assistantResponse !== "string" &&
          "tool_calls" in assistantResponse &&
          Array.isArray(assistantResponse.tool_calls) &&
          assistantResponse.tool_calls.length > 0
        ) {
          // Execute tool calls (only support get_project_stats for now)
          const toolCall = assistantResponse.tool_calls[0];
          if (toolCall.name === "get_project_stats") {
            const stats = await getProjectStats(input.projectId);
            const toolResult = JSON.stringify(stats);

            // Extract content from tool call response (could be string or array)
            const toolCallContent =
              typeof assistantResponse.content === "string"
                ? assistantResponse.content
                : "";

            // Add tool call and result to messages
            formattedMessages = [
              ...formattedMessages,
              {
                type: ChatMessageType.AssistantToolCall,
                role: ChatMessageRole.Assistant,
                content: toolCallContent,
                toolCalls: assistantResponse.tool_calls,
              },
              {
                type: ChatMessageType.ToolResult,
                role: ChatMessageRole.Tool,
                content: toolResult,
                toolCallId: toolCall.id,
              },
            ];

            // Make final LLM call with tool results
            assistantResponse = await fetchLLMCompletion({
              llmConnection: apiKey,
              messages: formattedMessages,
              modelParams: {
                provider: "anthropic",
                model: DEFAULT_MODEL,
                adapter: LLMAdapter.Anthropic,
              },
              streaming: false,
              traceSinkParams: {
                targetProjectId: input.projectId,
                traceId,
                traceName: `Assistant Message: ${input.conversationId.slice(0, 8)}`,
                environment: LangfuseInternalTraceEnvironment.Assistant,
                userId: ctx.session.user.id,
                metadata: {
                  conversation_id: input.conversationId,
                },
              },
            });
          }
        }

        // Extract content from response
        // fetchLLMCompletion can return:
        // - string: when no tools are used
        // - ToolCallResponse object: when tools are used (has content and tool_calls)
        let assistantContent: string;
        if (typeof assistantResponse === "string") {
          assistantContent = assistantResponse;
        } else if (
          typeof assistantResponse === "object" &&
          assistantResponse !== null &&
          "content" in assistantResponse
        ) {
          // Extract content from ToolCallResponse
          assistantContent =
            typeof assistantResponse.content === "string"
              ? assistantResponse.content
              : JSON.stringify(assistantResponse.content);
        } else {
          // Fallback: stringify the whole response
          assistantContent = JSON.stringify(assistantResponse);
        }

        // Save assistant message with trace ID
        const assistantMessage = await ctx.prisma.conversationMessage.create({
          data: {
            conversationId: input.conversationId,
            role: "assistant",
            content: assistantContent,
            traceId,
          },
        });

        return {
          userMessage,
          assistantMessage,
        };
      } catch (error) {
        logger.error("Failed to get assistant response", { error });

        // Provide more specific error messages
        let errorMessage = "Failed to get assistant response";
        if (isLLMCompletionError(error)) {
          errorMessage = error.message;
        } else if (error instanceof Error) {
          errorMessage = error.message;
        }

        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: errorMessage,
          cause: error,
        });
      }
    }),
});
