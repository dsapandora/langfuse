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
 * Convert conversation messages to ChatMessage format for LLM
 * Handles system messages, user messages, and assistant messages
 */
function formatMessagesForLLM(
  messages: Array<
    | { role: string; content: string }
    | { type: ChatMessageType; role: ChatMessageRole; content: string }
  >,
): ChatMessage[] {
  return messages.map((msg) => {
    // If already formatted as ChatMessage (system message), return as-is
    if ("type" in msg && msg.type === ChatMessageType.System) {
      return msg as ChatMessage;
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
              "You are an AI assistant integrated into Langfuse, an open-source LLM engineering platform. Langfuse helps teams develop, monitor, evaluate, and debug AI applications. You can help users understand how to use Langfuse features, analyze their traces and observations, and provide guidance on LLM engineering best practices.",
          }
        : null;

      const allMessages = [
        ...(systemMessage ? [systemMessage] : []),
        ...conversation.messages.map((m) => ({
          role: m.role,
          content: m.content,
        })),
        { role: "user" as const, content: input.content },
      ];
      const formattedMessages = formatMessagesForLLM(allMessages);

      // Generate trace ID for this LLM call
      const traceId = randomBytes(16).toString("hex");

      try {
        // Call LLM
        const assistantResponse = await fetchLLMCompletion({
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

        const assistantContent =
          typeof assistantResponse === "string"
            ? assistantResponse
            : JSON.stringify(assistantResponse);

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
