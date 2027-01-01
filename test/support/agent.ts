/**
 * Asks the MCP server questions the way an AI agent does, over the real protocol.
 *
 * @author Braydon (Rainnny)
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Diagnosis } from '../../src/core/result/index.ts';
import { createServer } from '../../src/mcp/server.ts';

export interface Answer<Structured> {
    text: string;
    failed: boolean;
    structured: Structured;
}

/** A connected client. It checks each structured answer against the schema the server announced. */
export async function connect(): Promise<Client> {
    const [near, far] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1.0.0' });
    await createServer().connect(far);
    await client.connect(near);
    await client.listTools();
    return client;
}

/** Calls one tool. */
export async function ask<Structured>(client: Client, name: string, input: Record<string, string | number | string[]>): Promise<Answer<Structured>> {
    const { content, structuredContent, isError } = await client.callTool({ name, arguments: input });
    return { text: (content as Array<{ text: string }>)[0]!.text, failed: isError === true, structured: structuredContent as Structured };
}

/** Every answer the server has about a report. */
export async function askAll(report: string): Promise<Array<Answer<unknown>>> {
    const client = await connect();
    const diagnosis = await ask<Diagnosis>(client, 'diagnose', { report });
    const answers: Array<Answer<unknown>> = [diagnosis];
    for (const { id } of (diagnosis.structured?.groups ?? []).flatMap(({ problems }) => problems)) {
        answers.push(await ask(client, 'explain_problem', { report, problem: id }), await ask(client, 'call_paths', { report, problem: id }));
    }
    await client.close();
    return answers;
}
