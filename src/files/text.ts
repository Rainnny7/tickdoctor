/**
 * Reads the text of a file that a person or their shell wrote.
 *
 * @author Braydon (Rainnny)
 */

/**
 * The text without a byte order mark, which editors on Windows put first. A shell there can also save two bytes
 * for each character. Runs in a browser too.
 */
export const decodeText = (bytes: Uint8Array): string => new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8').decode(bytes);
