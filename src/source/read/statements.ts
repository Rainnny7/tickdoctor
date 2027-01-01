/**
 * Splits code into statements and lines, for finding pieces of code in it.
 *
 * The code in `{}` and inside a string is not part of the statement around it, but
 * has statements of its own. So a method and what is in it are never one statement,
 * while a chain of calls over many lines is.
 *
 * @author Braydon (Rainnny)
 */
import { TEXT, type Tokens } from './tokens.ts';

/** At the end of a line they say that the next one goes on. At its start they go on with the one before. */
const GOES_ON_AFTER = new Set(['is', 'as', 'in', 'else', 'return', 'throw', 'by', 'where']);
const GOES_ON_WITH = new Set(['as', 'else', 'catch', 'finally', 'where', 'by']);

/** Whether Kotlin or Groovy code goes on from the line before a token. */
export function goesOn(tokens: Tokens, at: number): boolean {
    const before = tokens.sign(at - 1);
    if (before && !')]}>'.includes(before) && !(before === '!' && tokens.sign(at - 2) === '!') && !(before === '?')) {
        return !((before === '+' || before === '-') && tokens.sign(at - 2) === before);
    }
    if (before === '>' && tokens.sign(at - 2) === '-') {
        return true;
    }
    if (tokens.isName(at - 1) && GOES_ON_AFTER.has(tokens.value(at - 1))) {
        return true;
    }
    const sign = tokens.sign(at);
    return sign === '.' || sign === '?' || (sign === ':' && tokens.sign(at + 1) !== ':') || (sign === '&' && tokens.sign(at + 1) === '&') ||
        (sign === '|' && tokens.sign(at + 1) === '|') || (tokens.isName(at) && GOES_ON_WITH.has(tokens.value(at)));
}

/** Lists of token numbers, and in which of them each token is. */
export interface Groups {
    lists: number[][];
    /** The place in `lists` by token number. */
    of: Int32Array;
}

/** The statements of a file. The braces of a block belong to the statement around it. */
export function statementsOf(tokens: Tokens): Groups {
    interface Block {
        end: number;
        statement: number;
        last: number;
        /** The bracket that closes the list being read, inside which no statement ends. */
        listEnd: number;
    }
    const groups: Groups = { lists: [], of: new Int32Array(tokens.count) };
    const blocks: Block[] = [{ end: tokens.count, statement: -1, last: -1, listEnd: -1 }];

    const ends = (last: number, at: number): boolean => {
        const sign = tokens.sign(last);
        if (sign === ';') {
            return true;
        }
        // the numbers first: looking for a line break on a very long line would go over the rest of it for every token
        const isNewLine = tokens.line[at]! > tokens.line[last]! && tokens.text.lastIndexOf('\n', tokens.start[at]) >= tokens.end[last]!;
        if (sign === '}' && (tokens.sign(at) === '' || '@<{'.includes(tokens.sign(at)) || (tokens.sign(at) === '(' && isNewLine))) {
            return true;
        }
        return tokens.language !== 'java' && isNewLine && !goesOn(tokens, at);
    };

    for (let i = 0; i < tokens.count; i++) {
        while (blocks.length > 1 && i >= blocks.at(-1)!.end) {
            blocks.pop();
        }
        const block = blocks.at(-1)!;
        if (block.statement < 0 || (i > block.listEnd && ends(block.last, i))) {
            block.statement = groups.lists.push([]) - 1;
        }
        groups.lists[block.statement]!.push(i);
        groups.of[i] = block.statement;
        block.last = i;
        const sign = tokens.sign(i);
        if ((sign === '(' || sign === '[') && i > block.listEnd) {
            block.listEnd = tokens.pair[i]!;
        } else if (sign === '{' || (tokens.kind[i] === TEXT && tokens.pair[i]! > i + 1)) {
            blocks.push({ end: tokens.pair[i]!, statement: -1, last: -1, listEnd: -1 });
        }
    }
    return groups;
}

/** The lines of a file that hold code. The code inside a string is a line of its own. */
export function linesOfCode(tokens: Tokens): Groups {
    const groups: Groups = { lists: [], of: new Int32Array(tokens.count) };
    const levels = [{ end: tokens.count, list: -1, line: 0 }];
    for (let i = 0; i < tokens.count; i++) {
        while (levels.length > 1 && i >= levels.at(-1)!.end) {
            levels.pop();
        }
        const level = levels.at(-1)!;
        if (level.line !== tokens.line[i]) {
            level.line = tokens.line[i]!;
            level.list = groups.lists.push([]) - 1;
        }
        groups.lists[level.list]!.push(i);
        groups.of[i] = level.list;
        if (tokens.kind[i] === TEXT && tokens.pair[i]! > i + 1) {
            levels.push({ end: tokens.pair[i]!, list: -1, line: 0 });
        }
    }
    return groups;
}
