#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// Configuration from environment variables
const config = {
  baseUrl: process.env.ATLASSIAN_BASE_URL, // e.g., https://your-domain.atlassian.net
  email: process.env.ATLASSIAN_EMAIL,
  apiToken: process.env.ATLASSIAN_API_TOKEN,
};

// Helper to make authenticated requests to Atlassian API
async function atlassianFetch(
  path: string,
  options: RequestInit = {}
): Promise<Response> {
  if (!config.baseUrl || !config.email || !config.apiToken) {
    throw new Error(
      "Missing Atlassian configuration. Please set ATLASSIAN_BASE_URL, ATLASSIAN_EMAIL, and ATLASSIAN_API_TOKEN environment variables."
    );
  }

  const auth = Buffer.from(`${config.email}:${config.apiToken}`).toString(
    "base64"
  );

  const url = `${config.baseUrl}${path}`;
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Basic ${auth}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      ...options.headers,
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Atlassian API error (${response.status}): ${errorText}`
    );
  }

  return response;
}

// Create MCP server
const server = new McpServer({
  name: "atlassian-mcp",
  version: "0.1.0",
});

// Register get_confluence_page tool
server.registerTool(
  "get_confluence_page",
  {
    description:
      "Retrieve a Confluence page by its ID. Returns the page title, content, and metadata.",
    inputSchema: {
      pageId: z
        .string()
        .describe("The ID of the Confluence page to retrieve"),
      bodyFormat: z
        .enum(["storage", "atlas_doc_format", "view", "export_view"])
        .optional()
        .default("storage")
        .describe(
          "The format for the page body. 'storage' is the raw storage format, 'view' is rendered HTML, 'atlas_doc_format' is Atlassian Document Format (ADF)"
        ),
    },
  },
  async ({ pageId, bodyFormat }) => {
    try {
      // Use Confluence REST API v2
      const response = await atlassianFetch(
        `/wiki/api/v2/pages/${pageId}?body-format=${bodyFormat ?? "storage"}`
      );

      const page = (await response.json()) as {
        id: string;
        title: string;
        status: string;
        spaceId: string;
        parentId?: string;
        authorId: string;
        createdAt: string;
        version?: { number: number };
        body?: Record<string, { value: string }>;
        _links?: { webui?: string };
      };

      const result = {
        id: page.id,
        title: page.title,
        status: page.status,
        spaceId: page.spaceId,
        parentId: page.parentId,
        authorId: page.authorId,
        createdAt: page.createdAt,
        version: page.version?.number,
        body: page.body?.[bodyFormat ?? "storage"]?.value ?? null,
        webUrl: page._links?.webui
          ? `${config.baseUrl}/wiki${page._links.webui}`
          : null,
      };

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: [
          {
            type: "text" as const,
            text: `Error fetching Confluence page: ${message}`,
          },
        ],
        isError: true,
      };
    }
  }
);

// Register search_confluence tool
server.registerTool(
  "search_confluence",
  {
    description:
      "Search for Confluence pages using CQL (Confluence Query Language). Returns a list of matching pages.",
    inputSchema: {
      query: z
        .string()
        .describe(
          "CQL query string (e.g., 'type=page AND space=MYSPACE AND text~\"search term\"')"
        ),
      limit: z
        .number()
        .optional()
        .default(25)
        .describe("Maximum number of results to return (default: 25)"),
    },
  },
  async ({ query, limit }) => {
    try {
      const params = new URLSearchParams({
        cql: query,
        limit: String(limit ?? 25),
      });

      const response = await atlassianFetch(
        `/wiki/rest/api/content/search?${params}`
      );

      const data = (await response.json()) as {
        totalSize: number;
        results: Array<{
          id: string;
          title: string;
          type: string;
          status: string;
          _expandable?: { space?: string };
          _links?: { webui?: string };
        }>;
      };

      const results = data.results.map((page) => ({
        id: page.id,
        title: page.title,
        type: page.type,
        status: page.status,
        spaceKey: page._expandable?.space?.split("/").pop(),
        webUrl: page._links?.webui
          ? `${config.baseUrl}/wiki${page._links.webui}`
          : null,
      }));

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                totalSize: data.totalSize,
                results,
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: [
          {
            type: "text" as const,
            text: `Error searching Confluence: ${message}`,
          },
        ],
        isError: true,
      };
    }
  }
);

// Connect to stdio transport
const transport = new StdioServerTransport();
await server.connect(transport);

// Handle graceful shutdown
const shutdown = async () => {
  await server.close();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
