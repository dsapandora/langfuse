# Assistant Chat Feature - Documentation

This document describes the Assistant chat feature implementation for Langfuse, a ChatGPT-style chat interface integrated into the platform.

## Table of Contents

- [Overview](#overview)
- [Database Schema](#database-schema)
- [Database Migrations](#database-migrations)
- [API Endpoints](#api-endpoints)
- [How to Run and Access](#how-to-run-and-access)
- [Example API Calls](#example-api-calls)
- [Architecture](#architecture)
- [Tracing](#tracing)
- [Testing](#testing)
- [Future Improvements](#future-improvements)

## Overview

The Assistant feature provides a floating chat widget that allows users to interact with an AI assistant (Claude) directly within Langfuse. The assistant can:

- Answer questions about Langfuse
- Provide guidance on LLM engineering best practices
- Retrieve project statistics (traces count, observations count)
- Maintain conversation history

### Key Features

- **Floating Chat Widget**: Appears in the bottom-right corner of all authenticated pages
- **Conversation History**: All conversations are persisted in the database
- **Context-Aware**: The assistant knows it's integrated into Langfuse
- **Tool Support**: Can use tools to retrieve project statistics
- **Full Tracing**: All LLM calls are automatically traced using Langfuse's tracing infrastructure

## Database Schema

### Tables

#### `conversations`

Stores conversation metadata:

- `id` (String, Primary Key): Unique conversation identifier
- `project_id` (String, Foreign Key): Links to the project
- `user_id` (String, Foreign Key): Links to the user who created the conversation
- `title` (String, Optional): Conversation title (generated from first message)
- `created_at` (DateTime): When the conversation was created
- `updated_at` (DateTime): Last update timestamp

#### `conversation_messages`

Stores individual messages within conversations:

- `id` (String, Primary Key): Unique message identifier
- `conversation_id` (String, Foreign Key): Links to the conversation
- `role` (String): Message role (`user` or `assistant`)
- `content` (String, Text): Message content
- `trace_id` (String, Optional): Links to the Langfuse trace for assistant messages
- `created_at` (DateTime): When the message was created

### Relationships

- One `Conversation` has many `ConversationMessage`s
- `Conversation` belongs to one `Project` and one `User`
- `ConversationMessage` belongs to one `Conversation`

## Database Migrations

To apply the database migrations for the Assistant feature:

```bash
cd packages/shared
pnpm run db:migrate
```

This will create the `conversations` and `conversation_messages` tables in your PostgreSQL database.

### Migration Files

The migration files are located in:

```
packages/shared/prisma/migrations/[timestamp]_[name]/
```

## API Endpoints

The Assistant feature uses **tRPC** for type-safe API communication. All endpoints are under the `assistants` router.

### Endpoints

#### `assistants.list`

List all conversations for the current user in a project.

**Input:**

```typescript
{
  projectId: string;
}
```

**Output:**

```typescript
Array<{
  id: string;
  title: string | null;
  createdAt: Date;
  updatedAt: Date;
  _count: {
    messages: number;
  };
}>;
```

#### `assistants.getById`

Get a specific conversation with all its messages.

**Input:**

```typescript
{
  projectId: string;
  conversationId: string;
}
```

**Output:**

```typescript
{
  id: string;
  projectId: string;
  userId: string;
  title: string | null;
  createdAt: Date;
  updatedAt: Date;
  messages: Array<{
    id: string;
    conversationId: string;
    role: "user" | "assistant";
    content: string;
    traceId: string | null;
    createdAt: Date;
  }>;
}
```

#### `assistants.create`

Create a new conversation.

**Input:**

```typescript
{
  projectId: string
  title?: string
}
```

**Output:**

```typescript
{
  id: string;
  projectId: string;
  userId: string;
  title: string | null;
  createdAt: Date;
  updatedAt: Date;
}
```

#### `assistants.sendMessage`

Send a message in a conversation and get the assistant's response.

**Input:**

```typescript
{
  projectId: string;
  conversationId: string;
  content: string;
}
```

**Output:**

```typescript
{
  userMessage: {
    id: string;
    conversationId: string;
    role: "user";
    content: string;
    createdAt: Date;
  }
  assistantMessage: {
    id: string;
    conversationId: string;
    role: "assistant";
    content: string;
    traceId: string;
    createdAt: Date;
  }
}
```

## How to Run and Access

### Prerequisites

1. **Environment Variables**: Set `ANTHROPIC_API_KEY` in your `.env` file:

   ```bash
   ANTHROPIC_API_KEY=sk-ant-...
   ```

2. **Database**: Ensure migrations have been applied (see [Database Migrations](#database-migrations))

### Running the Application

1. **Start the development server:**

   ```bash
   pnpm run dev:web
   ```

2. **Access the Assistant:**
   - The Assistant chat widget appears as a floating button in the bottom-right corner of all authenticated pages
   - Click the button to open the chat interface
   - The widget is available on any page within a project

### Using the Assistant

1. **Start a Conversation:**
   - Click the floating chat button (bottom-right corner)
   - A new conversation is automatically created when you first open the chat

2. **View Conversation History:**
   - Click the history icon (clock icon) in the chat header to view past conversations
   - Click on any conversation to load its history

3. **Send Messages:**
   - Type your message in the input box
   - Press Enter or click the Send button
   - The assistant will respond using Claude

4. **New Conversation:**
   - Click the "+" button in the chat header to start a new conversation

## Example API Calls

### Using tRPC Client (Frontend)

```typescript
import { api } from "@/src/utils/api";

// List conversations
const conversations = await api.assistants.list.useQuery({
  projectId: "your-project-id",
});

// Create a new conversation
const createMutation = api.assistants.create.useMutation();
const conversation = await createMutation.mutateAsync({
  projectId: "your-project-id",
  title: "My Conversation", // optional
});

// Get conversation with messages
const conversationData = await api.assistants.getById.useQuery({
  projectId: "your-project-id",
  conversationId: conversation.id,
});

// Send a message
const sendMutation = api.assistants.sendMessage.useMutation();
const result = await sendMutation.mutateAsync({
  projectId: "your-project-id",
  conversationId: conversation.id,
  content: "Hello, assistant!",
});
```

### Using tRPC Caller (Backend/Testing)

```typescript
import { appRouter } from "@/src/server/api/root";
import { createInnerTRPCContext } from "@/src/server/api/trpc";
import { prisma } from "@langfuse/shared/src/db";

const ctx = createInnerTRPCContext({ session, headers: {} });
const caller = appRouter.createCaller({ ...ctx, prisma });

// List conversations
const conversations = await caller.assistants.list({
  projectId: "your-project-id",
});

// Create conversation
const conversation = await caller.assistants.create({
  projectId: "your-project-id",
});

// Get conversation
const conversationData = await caller.assistants.getById({
  projectId: "your-project-id",
  conversationId: conversation.id,
});

// Send message
const result = await caller.assistants.sendMessage({
  projectId: "your-project-id",
  conversationId: conversation.id,
  content: "Hello!",
});
```

## Architecture

### File Structure

```
web/src/features/assistants/
├── components/
│   └── AssistantChatWidget.tsx      # Main chat widget component
├── server/
│   └── router.ts                     # tRPC router with all endpoints
└── types.ts                          # TypeScript types (if needed)

packages/shared/prisma/
└── schema.prisma                     # Database schema (Conversation, ConversationMessage models)
```

### Key Components

#### `AssistantChatWidget.tsx`

The main React component that renders the floating chat widget. Features:

- Floating button to open/close chat
- Conversation list sidebar
- Message display area
- Input form for sending messages
- Integration with tRPC for API calls

#### `router.ts`

The tRPC router that handles all backend logic:

- `list`: Query to list conversations
- `getById`: Query to get a conversation with messages
- `create`: Mutation to create a new conversation
- `sendMessage`: Mutation to send a message and get assistant response

### Data Flow

1. **User sends a message:**
   - Frontend: User types message and submits
   - Frontend: Calls `assistants.sendMessage` mutation
   - Backend: Saves user message to database
   - Backend: Prepares messages for LLM (includes system message and history)
   - Backend: Calls Claude API via `fetchLLMCompletion`
   - Backend: Saves assistant response to database
   - Backend: Returns both messages to frontend
   - Frontend: Updates UI with new messages

2. **LLM Call Tracing:**
   - Each LLM call generates a trace ID
   - The trace is automatically created via `traceSinkParams` in `fetchLLMCompletion`
   - The trace ID is stored in `conversation_messages.trace_id`
   - All traces are visible in Langfuse's tracing interface

## Tracing

All LLM calls made by the Assistant are automatically traced using Langfuse's internal tracing infrastructure.

### Trace Details

- **Environment**: `langfuse-assistant` (defined in `LangfuseInternalTraceEnvironment`)
- **Trace Name**: `Assistant Message: [conversation-id-prefix]`
- **Metadata**: Includes `conversation_id` for linking
- **User ID**: Set to the current user's ID

### Viewing Traces

Traces created by the Assistant can be viewed in the Langfuse UI:

1. Go to the Traces page in your project
2. Filter by environment: `langfuse-assistant`
3. Or search for traces with the conversation ID in metadata

### Trace Structure

Each assistant message generates:

- A trace in ClickHouse (via `fetchLLMCompletion`)
- A link in the `conversation_messages.trace_id` field
- Full observability of inputs, outputs, tokens, latency, and costs

## Testing

### Backend Tests

Backend tests are located in:

```
web/src/__tests__/async/assistants-trpc.servertest.ts
```

**Run tests:**

```bash
cd web
pnpm test -- --testPathPatterns="assistants-trpc"
```

**Test Coverage:**

- Conversation listing
- Conversation creation
- Conversation retrieval
- Message sending
- User isolation (users can only see their own conversations)
- Error handling (404 for non-existent conversations)

### Frontend Tests

Frontend component tests are located in:

```
web/src/__tests__/assistants-widget.clienttest.tsx
```

**Run tests:**

```bash
cd web
pnpm test-client -- --testPathPattern="assistants-widget"
```

**Test Coverage:**

- Widget rendering
- Opening/closing chat
- Sending messages
- Displaying conversation history
- Loading states

### Running All Tests

```bash
cd web

# Backend tests (async)
pnpm test -- --testPathPattern="assistants"

# Frontend tests (client)
pnpm test-client -- --testPathPattern="assistants-widget"
```

## Configuration

### Model Configuration

The default model used is `claude-sonnet-4-5-20250929`. To change it, modify:

```typescript
// web/src/features/assistants/server/router.ts
const DEFAULT_MODEL = "claude-sonnet-4-5-20250929";
```

### API Key Configuration

The Assistant uses Anthropic API keys from two sources (in priority order):

1. **Project LLM API Keys**: API keys stored in the `llmApiKeys` table for the project
2. **Environment Variable**: `ANTHROPIC_API_KEY` in `.env` (fallback for development)

To configure a project API key:

1. Go to Project Settings in Langfuse
2. Add an Anthropic API key
3. The Assistant will use this key for all conversations in that project

## Tools

The Assistant has access to tools that extend its capabilities:

### `get_project_stats`

Retrieves basic statistics about the project.

**Returns:**

```typescript
{
  tracesCount: number;
  observationsCount: number;
}
```

**Usage:**
The assistant automatically uses this tool when users ask about:

- Project metrics
- Trace counts
- Observation counts
- General project statistics

## Error Handling

### Common Errors

1. **No API Key**: If no Anthropic API key is configured, the Assistant will return an error message asking to configure one.

2. **Conversation Not Found**: If a conversation ID doesn't exist or doesn't belong to the user, a 404 error is returned.

3. **LLM Errors**: Errors from the LLM API are caught and returned with descriptive error messages.

## Future Improvements

Potential enhancements for the Assistant feature:

1. **Additional Tools:**
   - Search traces by ID
   - Get trace details
   - Retrieve scores and metrics
   - Query observations

2. **Enhanced Features:**
   - Multi-turn tool usage (chains of tool calls)
   - Streaming responses
   - File attachments
   - Code execution
   - Action execution (create prompts, run evaluations, etc.)

3. **UI Improvements:**
   - Markdown rendering in messages
   - Code syntax highlighting
   - Message editing
   - Conversation sharing
   - Export conversations

4. **Performance:**
   - Conversation pagination
   - Message lazy loading
   - Optimistic updates improvements

5. **Customization:**
   - Custom system prompts per project
   - Model selection per conversation
   - Temperature and other model parameters

## Troubleshooting

### Assistant not appearing

- Ensure you're logged in
- Check that you're in a project context (projectId in URL)
- Verify the component is imported in `AuthenticatedLayout.tsx`

### Messages not sending

- Check that `ANTHROPIC_API_KEY` is set in `.env`
- Verify API key is valid
- Check browser console for errors
- Verify database migrations are applied

### Traces not appearing

- Ensure ClickHouse is running
- Check that tracing is enabled
- Verify trace ID is stored in `conversation_messages.trace_id`
- Look for traces with environment `langfuse-assistant`

## OpenAPI/Swagger Documentation

The Assistant feature currently uses **tRPC** for internal API communication. For public API access, the endpoints would need to be exposed via the public REST API following the pattern in `web/src/pages/api/public/`.

To expose Assistant endpoints in the public API:

1. Create types in `web/src/features/public-api/types/assistants.ts`
2. Create route handlers in `web/src/pages/api/public/v1/assistants/`
3. Update Fern API specs in `fern/apis/server/definition/`
4. Regenerate OpenAPI: `npx fern-api generate --api server`

See `.cursor/rules/public-api.mdc` for detailed guidelines on creating public API routes.

## Contributing

When contributing to the Assistant feature:

1. Follow the existing code patterns
2. Add tests for new functionality
3. Update this README with changes
4. Ensure all LLM calls are traced
5. Follow the project's coding standards

## License

This feature is part of Langfuse and follows the same license as the main project.
