#!/usr/bin/env node
/**
 * Writes docs/result.schema.json from the types in src/core/result/types.ts, which
 * stay the source of truth. Run `npm run result-schema` after changing them; a
 * test fails until then.
 *
 * It knows only the few kinds of type that file uses, and stops at any other.
 *
 * @author Braydon (Rainnny)
 */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import typescript from 'typescript';

const TYPES = new URL('../../src/core/result/types.ts', import.meta.url);
const OUTPUT = new URL('../../docs/result.schema.json', import.meta.url);

type Json = Record<string, unknown>;

/** The schema as the text of its file. */
export async function resultSchema(): Promise<string> {
    const file = typescript.createSourceFile('types.ts', await readFile(TYPES, 'utf8'), typescript.ScriptTarget.Latest, true);
    const definitions: Json = {};

    const about = (node: typescript.Node): Json => {
        const text = typescript.getJSDocCommentsAndTags(node).filter(typescript.isJSDoc)
            .map(({ comment }) => typescript.getTextOfJSDocComment(comment) ?? '').join(' ').replace(/\s+/g, ' ').trim();
        return text ? { description: text } : {};
    };
    const literal = (node: typescript.TypeNode): string | number | null | undefined => {
        if (!typescript.isLiteralTypeNode(node)) {
            return undefined;
        }
        const value = node.literal;
        return typescript.isStringLiteral(value) ? value.text : typescript.isNumericLiteral(value) ? Number(value.text) : value.kind === typescript.SyntaxKind.NullKeyword ? null : undefined;
    };
    const schemaOf = (node: typescript.TypeNode): Json => {
        const single = literal(node);
        if (single !== undefined) {
            return { const: single };
        }
        if (typescript.isUnionTypeNode(node)) {
            const values = node.types.map(literal);
            const others = node.types.filter((_, i) => values[i] === undefined).map(schemaOf);
            const listed = values.filter((value) => value !== undefined);
            if (!others.length) {
                return { enum: listed };
            }
            const [only] = others;
            if (others.length === 1 && listed.length === 1 && listed[0] === null && typeof only!['type'] === 'string') {
                return { ...only, type: [only!['type'], 'null'] };
            }
            return { anyOf: [...others, ...listed.map((value) => ({ const: value }))] };
        }
        if (typescript.isArrayTypeNode(node)) {
            return { type: 'array', items: schemaOf(node.elementType) };
        }
        if (typescript.isTypeReferenceNode(node) && node.typeName.getText() === 'Array' && node.typeArguments?.length === 1) {
            return { type: 'array', items: schemaOf(node.typeArguments[0]!) };
        }
        if (typescript.isTypeReferenceNode(node) && !node.typeArguments) {
            return { $ref: `#/$defs/${node.typeName.getText()}` };
        }
        const plain = { [typescript.SyntaxKind.StringKeyword]: 'string', [typescript.SyntaxKind.NumberKeyword]: 'number', [typescript.SyntaxKind.BooleanKeyword]: 'boolean' }[node.kind as number];
        if (!plain) {
            throw new Error(`no schema for the type ${node.getText()}`);
        }
        return { type: plain };
    };

    for (const statement of file.statements) {
        if (typescript.isTypeAliasDeclaration(statement)) {
            // the marked kinds of text, which are strings to everyone but the compiler
            definitions[statement.name.text] = { ...about(statement), type: 'string' };
        } else if (typescript.isInterfaceDeclaration(statement)) {
            const properties: Json = {};
            for (const member of statement.members) {
                if (!typescript.isPropertySignature(member) || !member.type || member.questionToken) {
                    throw new Error(`${statement.name.text}: every field has to be there, use null for one without a value`);
                }
                properties[member.name.getText()] = { ...about(member), ...schemaOf(member.type) };
            }
            definitions[statement.name.text] = { ...about(statement), type: 'object', additionalProperties: false, required: Object.keys(properties), properties };
        }
    }
    return `${JSON.stringify({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        title: 'The result of spark-reader',
        $ref: '#/$defs/ReportResult',
        $defs: definitions,
    }, null, 2)}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    await writeFile(OUTPUT, await resultSchema());
}
