/** @jest-environment node */

import type { Session } from "next-auth";
import { prisma } from "@langfuse/shared/src/db";
import { appRouter } from "@/src/server/api/root";
import { createInnerTRPCContext } from "@/src/server/api/trpc";
import { pruneDatabase } from "@/src/__tests__/test-utils";
import { TRPCError } from "@trpc/server";

const projectId = "7a88fb47-b4e2-43b8-a06c-a5ce950dc53a";
const orgId = "seed-org-id";
const userId = "user-1";

const session: Session = {
  expires: "1",
  user: {
    id: userId,
    canCreateOrganizations: true,
    name: "Demo User",
    organizations: [
      {
        id: orgId,
        name: "Test Organization",
        role: "OWNER",
        plan: "cloud:hobby",
        cloudConfig: undefined,
        metadata: {},
        projects: [
          {
            id: projectId,
            role: "ADMIN",
            retentionDays: 30,
            deletedAt: null,
            name: "Test Project",
            metadata: {},
          },
        ],
      },
    ],
    featureFlags: {
      excludeClickhouseRead: false,
      templateFlag: true,
    },
    admin: true,
  },
  environment: {} as any,
};

describe("assistants trpc", () => {
  beforeEach(async () => {
    await pruneDatabase();
    // Also clean up conversations specifically
    await prisma.conversationMessage.deleteMany();
    await prisma.conversation.deleteMany();
  });

  beforeAll(async () => {
    // Create organization and project for tests
    await prisma.organization.upsert({
      where: { id: orgId },
      create: {
        id: orgId,
        name: "Test Organization",
        cloudConfig: { plan: "hobby" },
      },
      update: {},
    });

    await prisma.project.upsert({
      where: { id: projectId },
      create: {
        id: projectId,
        name: "Test Project",
        orgId: orgId,
      },
      update: {},
    });

    // Create user if it doesn't exist
    await prisma.user.upsert({
      where: { id: userId },
      create: {
        id: userId,
        email: "demo@test.com",
        name: "Demo User",
      },
      update: {},
    });

    // Create organization membership for user
    const orgMembership = await prisma.organizationMembership.upsert({
      where: {
        orgId_userId: {
          orgId: orgId,
          userId: userId,
        },
      },
      create: {
        orgId: orgId,
        userId: userId,
        role: "OWNER",
      },
      update: {},
    });

    // Create project membership (requires orgMembershipId)
    await prisma.projectMembership.upsert({
      where: {
        projectId_userId: {
          projectId: projectId,
          userId: userId,
        },
      },
      create: {
        orgMembershipId: orgMembership.id,
        projectId: projectId,
        userId: userId,
        role: "ADMIN",
      },
      update: {},
    });
  });

  const ctx = createInnerTRPCContext({ session, headers: {} });
  const caller = appRouter.createCaller({ ...ctx, prisma });

  // Helper to get caller with fresh context for each test
  const getCaller = () => {
    const testCtx = createInnerTRPCContext({ session, headers: {} });
    return appRouter.createCaller({ ...testCtx, prisma });
  };

  describe("assistants.list", () => {
    it("should return empty array when no conversations exist", async () => {
      const result = await caller.assistants.list({ projectId });

      expect(result).toEqual([]);
    });

    it("should list conversations for the current user", async () => {
      // Create a conversation
      const conversation = await caller.assistants.create({
        projectId,
        title: "Test Conversation",
      });

      const result = await caller.assistants.list({ projectId });

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        id: conversation.id,
        title: "Test Conversation",
      });
    });

    it("should only return conversations for the current user", async () => {
      // Create user-2 for this test
      const user2Id = "user-2";
      await prisma.user.upsert({
        where: { id: user2Id },
        create: {
          id: user2Id,
          email: "user2@test.com",
          name: "User 2",
        },
        update: {},
      });

      // Create organization membership for user-2
      const orgMembership2 = await prisma.organizationMembership.upsert({
        where: {
          orgId_userId: {
            orgId: orgId,
            userId: user2Id,
          },
        },
        create: {
          orgId: orgId,
          userId: user2Id,
          role: "MEMBER",
        },
        update: {},
      });

      // Create project membership for user-2
      await prisma.projectMembership.upsert({
        where: {
          projectId_userId: {
            projectId: projectId,
            userId: user2Id,
          },
        },
        create: {
          orgMembershipId: orgMembership2.id,
          projectId: projectId,
          userId: user2Id,
          role: "MEMBER",
        },
        update: {},
      });

      // Create conversation for user-1
      await caller.assistants.create({
        projectId,
        title: "User 1 Conversation",
      });

      // Create a different session for user-2
      const session2: Session = {
        ...session,
        user: {
          ...session.user!,
          id: user2Id,
        },
      };
      const ctx2 = createInnerTRPCContext({ session: session2, headers: {} });
      const caller2 = appRouter.createCaller({ ...ctx2, prisma });

      // Create conversation for user-2
      await caller2.assistants.create({
        projectId,
        title: "User 2 Conversation",
      });

      // List conversations for user-1
      const result = await caller.assistants.list({ projectId });

      expect(result).toHaveLength(1);
      expect(result[0]?.title).toBe("User 1 Conversation");
    });
  });

  describe("assistants.create", () => {
    it("should create a new conversation", async () => {
      const result = await caller.assistants.create({ projectId });

      expect(result).toMatchObject({
        projectId,
        userId: session.user?.id,
        title: null,
      });
      expect(result.id).toBeDefined();
      expect(result.createdAt).toBeInstanceOf(Date);
    });

    it("should create a conversation with a title", async () => {
      const result = await caller.assistants.create({
        projectId,
        title: "My Test Conversation",
      });

      expect(result.title).toBe("My Test Conversation");
    });
  });

  describe("assistants.getById", () => {
    it("should return a conversation with its messages", async () => {
      const conversation = await caller.assistants.create({ projectId });

      const result = await caller.assistants.getById({
        projectId,
        conversationId: conversation.id,
      });

      expect(result).toMatchObject({
        id: conversation.id,
        projectId,
        userId: session.user?.id,
      });
      expect(result.messages).toEqual([]);
    });

    it("should return 404 for non-existent conversation", async () => {
      await expect(
        caller.assistants.getById({
          projectId,
          conversationId: "non-existent-id",
        }),
      ).rejects.toThrow("Conversation not found");
    });

    it("should not return conversations from other users", async () => {
      const conversation = await caller.assistants.create({ projectId });

      // Try to access with different user
      const session2: Session = {
        ...session,
        user: {
          ...session.user!,
          id: "user-2",
        },
      };
      const ctx2 = createInnerTRPCContext({ session: session2, headers: {} });
      const caller2 = appRouter.createCaller({ ...ctx2, prisma });

      await expect(
        caller2.assistants.getById({
          projectId,
          conversationId: conversation.id,
        }),
      ).rejects.toThrow("Conversation not found");
    });
  });

  describe("assistants.sendMessage", () => {
    it("should create user message and get assistant response", async () => {
      const conversation = await caller.assistants.create({ projectId });

      // Mock or set ANTHROPIC_API_KEY for testing
      // In a real test, you might want to mock fetchLLMCompletion
      const originalApiKey = process.env.ANTHROPIC_API_KEY;
      if (!originalApiKey) {
        // Skip test if no API key is available
        console.warn("Skipping sendMessage test - ANTHROPIC_API_KEY not set");
        return;
      }

      const result = await caller.assistants.sendMessage({
        projectId,
        conversationId: conversation.id,
        content: "Hello, assistant!",
      });

      expect(result.userMessage).toMatchObject({
        conversationId: conversation.id,
        role: "user",
        content: "Hello, assistant!",
      });

      expect(result.assistantMessage).toMatchObject({
        conversationId: conversation.id,
        role: "assistant",
      });
      expect(result.assistantMessage.content).toBeDefined();
      expect(result.assistantMessage.traceId).toBeDefined();
    }, 30000); // Increase timeout for LLM calls

    it("should generate conversation title from first message", async () => {
      const conversation = await caller.assistants.create({ projectId });

      if (!process.env.ANTHROPIC_API_KEY) {
        console.warn("Skipping sendMessage test - ANTHROPIC_API_KEY not set");
        return;
      }

      await caller.assistants.sendMessage({
        projectId,
        conversationId: conversation.id,
        content: "This is my first message to the assistant",
      });

      const updatedConversation = await caller.assistants.getById({
        projectId,
        conversationId: conversation.id,
      });

      expect(updatedConversation.title).toBe(
        "This is my first message to the assistant",
      );
    }, 30000);

    it("should maintain conversation history across messages", async () => {
      const conversation = await caller.assistants.create({ projectId });

      if (!process.env.ANTHROPIC_API_KEY) {
        console.warn("Skipping sendMessage test - ANTHROPIC_API_KEY not set");
        return;
      }

      await caller.assistants.sendMessage({
        projectId,
        conversationId: conversation.id,
        content: "First message",
      });

      await caller.assistants.sendMessage({
        projectId,
        conversationId: conversation.id,
        content: "Second message",
      });

      const result = await caller.assistants.getById({
        projectId,
        conversationId: conversation.id,
      });

      expect(result.messages).toHaveLength(4); // 2 user + 2 assistant messages
      expect(result.messages[0]?.content).toBe("First message");
      expect(result.messages[2]?.content).toBe("Second message");
    }, 60000);

    it("should return 404 for non-existent conversation", async () => {
      if (!process.env.ANTHROPIC_API_KEY) {
        console.warn("Skipping sendMessage test - ANTHROPIC_API_KEY not set");
        return;
      }

      await expect(
        caller.assistants.sendMessage({
          projectId,
          conversationId: "non-existent-id",
          content: "Hello",
        }),
      ).rejects.toThrow("Conversation not found");
    });
  });
});
